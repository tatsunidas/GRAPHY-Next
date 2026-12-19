import { describe, expect, it } from "vitest";
import { Centerline3D } from "../viewer/centerline";
import { transposeDirection, type LabelVolume, type VolumeGeom } from "../viewer/labelVolume";
import type { Vec3 } from "../viewer/reslice";
import { labelVolumeToPath, polylineLength, resamplePolyline, smoothPolyline } from "./maskPath";

// 曲がった管: 中心線 c(s) = (20 + 14 sin(πs/60), 20 + 0.1 s, 6 + s)、s∈[0,60] mm、半径 4 mm。斜めの格子（患者座標は軸に揃わない）に置く。
const center = (s: number): Vec3 => [20 + 14 * Math.sin((Math.PI * s) / 60), 20 + 0.1 * s, 6 + s];
const SP: Vec3 = [1, 1, 1.5];
const DIMS: Vec3 = [48, 40, 50];
const ORIGIN: Vec3 = [-30, 12, -100];
const c30 = Math.cos(Math.PI / 6);
const s30 = Math.sin(Math.PI / 6);
// 行優先 [dirI, dirJ, dirK]（面内で 30° 回す）
const DIR = [c30, s30, 0, -s30, c30, 0, 0, 0, 1];
const toWorld = (p: Vec3): Vec3 => [
  ORIGIN[0] + p[0] * DIR[0] + p[1] * DIR[3] + p[2] * DIR[6],
  ORIGIN[1] + p[0] * DIR[1] + p[1] * DIR[4] + p[2] * DIR[7],
  ORIGIN[2] + p[0] * DIR[2] + p[1] * DIR[5] + p[2] * DIR[8],
];
const geom: VolumeGeom = { dims: DIMS, spacing: SP, origin: ORIGIN, direction: transposeDirection(DIR) };
/** 制御点を通る曲線（内視鏡が走る線）を 0.5 mm ごとに。 */
function curveSamples(points: Vec3[]): Vec3[] {
  const cl = new Centerline3D();
  for (const p of points) cl.addControlPoint([p[0], p[1], p[2]]);
  const total = cl.getTotalLength();
  const n = Math.ceil(total / 0.5) + 1;
  return Array.from({ length: n }, (_, i) => cl.frameAt((total * i) / (n - 1), "ROTATION_MINIMIZING").position as Vec3);
}

function tube(radius: number): LabelVolume {
  const data = new Uint8Array(DIMS[0] * DIMS[1] * DIMS[2]);
  const cs = Array.from({ length: 241 }, (_, i) => center(i / 4));
  for (let k = 0; k < DIMS[2]; k++)
    for (let j = 0; j < DIMS[1]; j++)
      for (let i = 0; i < DIMS[0]; i++) {
        const p: Vec3 = [i * SP[0], j * SP[1], k * SP[2]];
        if (cs.some((c) => (c[0] - p[0]) ** 2 + (c[1] - p[1]) ** 2 + (c[2] - p[2]) ** 2 <= radius * radius)) data[i + DIMS[0] * (j + DIMS[1] * k)] = 1;
      }
  return { geom, data } as LabelVolume;
}
/** 点から、式の中心線（患者座標）までの距離。 */
const truth = Array.from({ length: 2401 }, (_, i) => toWorld(center(i / 40)));
const distToTruth = (p: Vec3) => Math.sqrt(Math.min(...truth.map((c) => (c[0] - p[0]) ** 2 + (c[1] - p[1]) ** 2 + (c[2] - p[2]) ** 2)));

describe("マスク → 経路", () => {
  it("曲がった管のマスクから、式の中心線に沿った経路ができる（±1.5 mm、端まで届く、手で直せる点数）", () => {
    const r = labelVolumeToPath(tube(4));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const worst = Math.max(...curveSamples(r.points).map(distToTruth));
    expect(worst).toBeLessThan(1.5);
    // 式の長さ（数値積分）の 85〜103 %（端は半径ぶん短くなる。階段状のままだと長く出る）
    let len = 0;
    for (let i = 1; i < truth.length; i++) len += Math.hypot(truth[i][0] - truth[i - 1][0], truth[i][1] - truth[i - 1][1], truth[i][2] - truth[i - 1][2]);
    expect(r.lengthMm / len).toBeGreaterThan(0.85);
    const curveLen = polylineLength(curveSamples(r.points));
    expect(curveLen / len).toBeGreaterThan(0.85);
    expect(curveLen / len).toBeLessThan(1.03);
    expect(r.points.length).toBeGreaterThanOrEqual(4);
    expect(r.points.length).toBeLessThan(80);
    // 両端が、管の両端の近くにある
    const ends = [distEnd(r.points[0]), distEnd(r.points[r.points.length - 1])].sort((a, b) => a - b);
    expect(ends[1]).toBeLessThan(8);
  });
  const distEnd = (p: Vec3) => Math.min(...[truth[0], truth[truth.length - 1]].map((c) => Math.hypot(c[0] - p[0], c[1] - p[1], c[2] - p[2])));

  it("ならし: 階段状の折れ線（真っすぐな線の上の 1 mm の段差）が、線の近くへ戻る。両端は動かない。まっすぐな線は変わらない", () => {
    // 斜め 45° の線を、ボクセルの階段（x と y を交互に 1 mm ずつ）でたどったもの
    const stairs: Vec3[] = Array.from({ length: 41 }, (_, i) => [Math.ceil(i / 2), Math.floor(i / 2), 0] as Vec3);
    const even = resamplePolyline(stairs, 0.5);
    expect(even[0]).toEqual(stairs[0]);
    expect(even[even.length - 1][0]).toBeCloseTo(20, 6);
    for (let i = 1; i < even.length; i++) expect(Math.hypot(even[i][0] - even[i - 1][0], even[i][1] - even[i - 1][1])).toBeLessThan(0.51);
    const sm = smoothPolyline(even, 4);
    const offLine = (p: Vec3) => Math.abs(p[0] - p[1] - 0.5) / Math.SQRT2; // 階段の中心線 x − y = 0.5
    const mid = (a: Vec3[]) => a.slice(8, -8);
    expect(Math.max(...mid(even).map(offLine))).toBeGreaterThan(0.3);
    expect(Math.max(...mid(sm).map(offLine))).toBeLessThan(0.08);
    expect(sm[0]).toEqual(even[0]);
    expect(sm[sm.length - 1]).toEqual(even[even.length - 1]);
    expect(polylineLength(sm) / (20 * Math.SQRT2)).toBeLessThan(1.02); // 階段は 40 mm、線は 28.3 mm
    const line: Vec3[] = Array.from({ length: 21 }, (_, i) => [i, 2 * i, -i] as Vec3);
    smoothPolyline(line, 4).forEach((p, i) => p.forEach((c, k) => expect(c).toBeCloseTo(line[i][k], 9)));
  });

  it("負例: 空のマスク・小さな塊からは経路を作らない", () => {
    const empty = { geom, data: new Uint8Array(DIMS[0] * DIMS[1] * DIMS[2]) } as LabelVolume;
    expect(labelVolumeToPath(empty)).toEqual({ ok: false, reason: "noCenterline" });
    const blob = { geom, data: new Uint8Array(DIMS[0] * DIMS[1] * DIMS[2]) } as LabelVolume;
    for (let k = 10; k < 12; k++) for (let j = 10; j < 12; j++) for (let i = 10; i < 12; i++) (blob.data as Uint8Array)[i + DIMS[0] * (j + DIMS[1] * k)] = 1;
    expect(labelVolumeToPath(blob)).toEqual({ ok: false, reason: "noCenterline" });
  });
});
