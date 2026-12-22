import { describe, expect, it } from "vitest";
import {
  buildThresholdSurface,
  defaultThresholds,
  downsampledGeom,
  downsampleForSurface,
  keepLargestComponent,
  surfaceAreaMm2,
  surfaceFits,
  type SurfaceGeom,
} from "./thresholdSurface";

const ID = [1, 0, 0, 0, 1, 0, 0, 0, 1];

/** 局所（index*spacing）の座標で球の層を作る。内=hiIn、外=hiOut の同心層、背景 bg。 */
function sphereVolume(
  geom: SurfaceGeom,
  spheres: { c: [number, number, number]; r: number; v: number }[],
  bg = -1000,
  ramp = true,
): Int16Array {
  const [nx, ny, nz] = geom.dims;
  const d = new Int16Array(nx * ny * nz);
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const p: [number, number, number] = [i * geom.spacing[0], j * geom.spacing[1], k * geom.spacing[2]];
        let v = bg;
        for (const s of spheres) {
          const dist = Math.hypot(p[0] - s.c[0], p[1] - s.c[1], p[2] - s.c[2]);
          // ramp: 境界をまたぐ 1 ボクセルの部分容積（実画像の縁と同じ）。false は 2 値（階段）。
          const f = ramp ? Math.min(1, Math.max(0, 0.5 + (s.r - dist) / Math.min(...geom.spacing))) : dist < s.r ? 1 : 0;
          v = Math.max(v, Math.round(bg + (s.v - bg) * f));
        }
        d[(k * ny + j) * nx + i] = v;
      }
  return d;
}

function worldOf(geom: SurfaceGeom, v: number[]): number[] {
  const d = geom.direction, o = geom.origin;
  return [
    o[0] + d[0] * v[0] + d[1] * v[1] + d[2] * v[2],
    o[1] + d[3] * v[0] + d[4] * v[1] + d[5] * v[2],
    o[2] + d[6] * v[0] + d[7] * v[1] + d[8] * v[2],
  ];
}

function closedVolume(a: { points: Float32Array; tris: Uint32Array }): number {
  const P = a.points;
  let v6 = 0;
  for (let t = 0; t < a.tris.length; t += 3) {
    const i = a.tris[t] * 3, j = a.tris[t + 1] * 3, k = a.tris[t + 2] * 3;
    v6 += P[i] * (P[j + 1] * P[k + 2] - P[j + 2] * P[k + 1]) - P[i + 1] * (P[j] * P[k + 2] - P[j + 2] * P[k]) + P[i + 2] * (P[j] * P[k + 1] - P[j + 1] * P[k]);
  }
  return Math.abs(v6) / 6;
}

function radiiFrom(points: Float32Array, center: number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < points.length; i += 3)
    out.push(Math.hypot(points[i] - center[0], points[i + 1] - center[1], points[i + 2] - center[2]));
  return out;
}

const N = 48;
const geomA: SurfaceGeom = { dims: [N, N, N], spacing: [1, 1, 1], origin: [0, 0, 0], direction: ID };
const cA: [number, number, number] = [24, 24, 24];

describe("buildThresholdSurface", () => {
  it("球（縁は部分容積）: しきい値＝中間値で、半径が真値 ±1 voxel、面積・体積が ±1.5%", () => {
    const r = 16;
    const vol = sphereVolume(geomA, [{ c: cA, r, v: 300 }]);
    const s = buildThresholdSurface(vol, geomA, { threshold: -350, smoothIterations: 0, largestOnly: false })!;
    expect(s).not.toBeNull();
    const rad = radiiFrom(s.points, cA);
    expect(Math.max(...rad)).toBeLessThanOrEqual(r + 1);
    expect(Math.min(...rad)).toBeGreaterThanOrEqual(r - 1);
    expect(Math.abs(surfaceAreaMm2(s) / (4 * Math.PI * r * r) - 1)).toBeLessThan(0.015);
    expect(Math.abs(closedVolume(s) / ((4 / 3) * Math.PI * r ** 3) - 1)).toBeLessThan(0.015);
  });

  it("2 値の球（階段）: 半径は ±1 voxel だが、面積は階段のぶん真値より大きい（記録: 5% 前後）", () => {
    const r = 16;
    const vol = sphereVolume(geomA, [{ c: cA, r, v: 300 }], -1000, false);
    const s = buildThresholdSurface(vol, geomA, { threshold: 0, smoothIterations: 0, largestOnly: false })!;
    const rad = radiiFrom(s.points, cA);
    expect(Math.max(...rad)).toBeLessThanOrEqual(r + 1);
    expect(Math.min(...rad)).toBeGreaterThanOrEqual(r - 1);
    const ratio = surfaceAreaMm2(s) / (4 * Math.PI * r * r);
    expect(ratio).toBeGreaterThan(0.98);
    expect(ratio).toBeLessThan(1.08);
  });

  it("2 層の同心球: しきい値ごとにその層の半径になる", () => {
    const vol = sphereVolume(geomA, [
      { c: cA, r: 18, v: 100 }, // 皮膚
      { c: cA, r: 9, v: 700 }, // 骨
    ]);
    const skin = buildThresholdSurface(vol, geomA, { threshold: 0, smoothIterations: 0, largestOnly: false })!;
    const bone = buildThresholdSurface(vol, geomA, { threshold: 400, smoothIterations: 0, largestOnly: false })!;
    expect(Math.max(...radiiFrom(skin.points, cA))).toBeLessThanOrEqual(19);
    expect(Math.min(...radiiFrom(skin.points, cA))).toBeGreaterThanOrEqual(17);
    expect(Math.max(...radiiFrom(bone.points, cA))).toBeLessThanOrEqual(10);
    expect(Math.min(...radiiFrom(bone.points, cA))).toBeGreaterThanOrEqual(8);
  });

  it("しきい値を上げると面が縮む（単調）", () => {
    // 半径方向に値が下がるなだらかな球
    const [nx, ny, nz] = geomA.dims;
    const d = new Int16Array(nx * ny * nz);
    for (let k = 0; k < nz; k++)
      for (let j = 0; j < ny; j++)
        for (let i = 0; i < nx; i++)
          d[(k * ny + j) * nx + i] = Math.round(1000 - 60 * Math.hypot(i - 24, j - 24, k - 24));
    const mean = (th: number) => {
      const s = buildThresholdSurface(d, geomA, { threshold: th, smoothIterations: 0, largestOnly: false })!;
      const r = radiiFrom(s.points, cA);
      return r.reduce((a, b) => a + b, 0) / r.length;
    };
    expect(mean(200)).toBeGreaterThan(mean(400));
    expect(mean(400)).toBeGreaterThan(mean(700));
  });

  it("原点ずれ・異方性・傾いた direction でも、頂点が式の LPS 位置に一致する", () => {
    const th = 0.5; // 30°回転（k 軸まわり）＋ x 軸まわり 20°
    const ct = Math.cos(th), st = Math.sin(th);
    const cp = Math.cos(0.35), sp = Math.sin(0.35);
    // R = Rx(0.35) * Rz(0.5)
    const Rz = [ct, -st, 0, st, ct, 0, 0, 0, 1];
    const Rx = [1, 0, 0, 0, cp, -sp, 0, sp, cp];
    const R: number[] = [];
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) R.push(Rx[r * 3] * Rz[c] + Rx[r * 3 + 1] * Rz[3 + c] + Rx[r * 3 + 2] * Rz[6 + c]);
    const g: SurfaceGeom = { dims: [40, 40, 24], spacing: [0.8, 0.8, 2.5], origin: [-120.5, 33.25, 210], direction: R };
    const cLocal: [number, number, number] = [16, 16, 30]; // mm（index*spacing の局所）
    const r = 11;
    const vol = sphereVolume(g, [{ c: cLocal, r, v: 500 }]);
    const s = buildThresholdSurface(vol, g, { threshold: 0, smoothIterations: 0, largestOnly: false })!;
    const cw = worldOf(g, cLocal);
    const rad = radiiFrom(s.points, cw);
    const tol = 2.5; // 最大の間隔 1 voxel
    expect(Math.max(...rad)).toBeLessThanOrEqual(r + tol);
    expect(Math.min(...rad)).toBeGreaterThanOrEqual(r - tol);
    // 重心が真の中心に一致（転置・原点の無視ならここで大きくずれる）
    const mc = [0, 0, 0];
    for (let i = 0; i < s.points.length; i += 3) for (let a = 0; a < 3; a++) mc[a] += s.points[i + a] / (s.points.length / 3);
    for (let a = 0; a < 3; a++) expect(Math.abs(mc[a] - cw[a])).toBeLessThan(1);
  });

  it("最大の連結成分だけ: 小さな破片が消え、オフでは残る", () => {
    const vol = sphereVolume(geomA, [
      { c: [18, 24, 24], r: 12, v: 300 },
      { c: [42, 24, 24], r: 3, v: 300 },
    ]);
    const off = buildThresholdSurface(vol, geomA, { threshold: 0, smoothIterations: 0, largestOnly: false })!;
    const on = buildThresholdSurface(vol, geomA, { threshold: 0, smoothIterations: 0, largestOnly: true })!;
    const maxX = (a: { points: Float32Array }) => {
      let m = -Infinity;
      for (let i = 0; i < a.points.length; i += 3) m = Math.max(m, a.points[i]);
      return m;
    };
    expect(maxX(off)).toBeGreaterThan(40); // 破片がある
    expect(maxX(on)).toBeLessThan(31); // 大きい球だけ（18+12=30）
    expect(on.tris.length).toBeLessThan(off.tris.length);
  });

  it("値域の外のしきい値・一様な画素・非有限・サイズ不一致は null", () => {
    const vol = sphereVolume(geomA, [{ c: cA, r: 10, v: 300 }]);
    expect(buildThresholdSurface(vol, geomA, { threshold: 5000, smoothIterations: 0, largestOnly: false })).toBeNull();
    expect(buildThresholdSurface(vol, geomA, { threshold: -5000, smoothIterations: 0, largestOnly: false })).toBeNull();
    expect(buildThresholdSurface(new Int16Array(N * N * N).fill(7), geomA, { threshold: 0, smoothIterations: 0, largestOnly: false })).toBeNull();
    expect(buildThresholdSurface(vol, geomA, { threshold: NaN, smoothIterations: 0, largestOnly: false })).toBeNull();
    expect(buildThresholdSurface(vol.subarray(1), geomA, { threshold: 0, smoothIterations: 0, largestOnly: false })).toBeNull();
  });

  it("平滑化ありでも面ができ、半径は少し痩せる範囲に収まる（記録用）", () => {
    const r = 16;
    const vol = sphereVolume(geomA, [{ c: cA, r, v: 300 }]);
    const s = buildThresholdSurface(vol, geomA, { threshold: 0, smoothIterations: 15, largestOnly: false })!;
    const rad = radiiFrom(s.points, cA);
    const mean = rad.reduce((a, b) => a + b, 0) / rad.length;
    expect(mean).toBeGreaterThan(r - 1.5);
    expect(mean).toBeLessThan(r + 1);
  });
});

describe("補助", () => {
  it("keepLargestComponent: 三角形が無ければ空", () => {
    const o = keepLargestComponent({ points: new Float32Array(0), tris: new Uint32Array(0) });
    expect(o.tris.length).toBe(0);
  });
  it("surfaceFits の境界", () => {
    const mb = 1024 * 1024;
    expect(surfaceFits(100 * mb, 2, 400).fits).toBe(true); // 200+64=264 ≤ 400
    expect(surfaceFits(100 * mb, 2, 263).fits).toBe(false);
    expect(surfaceFits(100 * mb, 2, 264).fits).toBe(true);
  });
  it("defaultThresholds: 窓の中心と上端。値域の外は端へ寄せる", () => {
    expect(defaultThresholds(40, 400, [-1000, 3000])).toEqual([40, 240]);
    expect(defaultThresholds(40, 400, [-1000, 100])).toEqual([40, 100]);
    expect(defaultThresholds(-2000, 400, [-1000, 100])).toEqual([-1000, -1000]);
  });
});

describe("解像度を下げて作る", () => {
  const rot = (a: number, b: number): number[] => {
    const [ca, sa, cb, sb] = [Math.cos(a), Math.sin(a), Math.cos(b), Math.sin(b)];
    return [ca, -sa * cb, sa * sb, sa, ca * cb, -ca * sb, 0, sb, cb];
  };
  const c: [number, number, number] = [31, 33, 29];
  const R = 20;
  const cases: [string, SurfaceGeom][] = [
    ["軸並び・原点 0", { dims: [64, 66, 62], spacing: [1, 1, 1], origin: [0, 0, 0], direction: ID }],
    ["斜位・原点ずれ・奇数の寸法", { dims: [65, 67, 61], spacing: [1, 1, 1], origin: [7, -11, 13], direction: rot(0.44, 0.26) }],
  ];

  for (const [name, geom] of cases) {
    it(`${name}: 1/2・1/4 の面の中心と半径が、患者座標でずれない`, () => {
      const data = sphereVolume(geom, [{ c, r: R, v: 700 }]);
      const truth = worldOf(geom, c);
      const full = buildThresholdSurface(data, geom, { threshold: -150, smoothIterations: 0, largestOnly: false })!;
      for (const resolution of [2, 4] as const) {
        const s = buildThresholdSurface(data, geom, { threshold: -150, smoothIterations: 0, largestOnly: false, resolution })!;
        const n = s.points.length / 3;
        const center = [0, 0, 0];
        for (let i = 0; i < s.points.length; i++) center[i % 3] += s.points[i] / n;
        expect(Math.hypot(center[0] - truth[0], center[1] - truth[1], center[2] - truth[2])).toBeLessThan(0.25);
        // しきい値は中点（背景 -1000 と球 700 の -150）なので、面は半径 R の所。縮めた画素 1 個分まで。
        let mean = 0;
        for (let i = 0; i < s.points.length; i += 3) mean += Math.hypot(s.points[i] - truth[0], s.points[i + 1] - truth[1], s.points[i + 2] - truth[2]) / n;
        expect(Math.abs(mean - R)).toBeLessThan(1);
        const ratio = s.tris.length / full.tris.length;
        expect(ratio).toBeGreaterThan(0.7 / resolution ** 2);
        expect(ratio).toBeLessThan(1.4 / resolution ** 2);
        expect(s.closed).toBe(true);
      }
    });
  }

  it("もともと粗い軸は、必要以上に粗くしない", () => {
    const g: SurfaceGeom = { dims: [100, 100, 20], spacing: [0.5, 0.5, 2], origin: [0, 0, 0], direction: ID };
    expect(downsampledGeom(g, 2).dims).toEqual([50, 50, 20]);
    expect(downsampledGeom(g, 2).spacing).toEqual([1, 1, 2]);
    expect(downsampledGeom(g, 4).dims).toEqual([25, 25, 20]);
  });

  it("箱平均で値の単位は変わらず、新しい原点は最初の箱の中心", () => {
    const g: SurfaceGeom = { dims: [4, 2, 2], spacing: [1, 1, 1], origin: [10, 0, 0], direction: ID };
    const out = downsampleForSurface(Int16Array.from({ length: 16 }, (_, i) => (i % 4) * 100), g, 2);
    expect(out.geom.dims).toEqual([2, 2, 2]);
    expect(Array.from(out.data).slice(0, 2)).toEqual([50, 250]);
    expect(out.geom.origin).toEqual([10.5, 0, 0]);
    expect(out.geom.spacing).toEqual([2, 1, 1]);
  });

  it("元のままは、画素も格子もそのまま", () => {
    const g: SurfaceGeom = { dims: [2, 2, 2], spacing: [1, 1, 1], origin: [0, 0, 0], direction: ID };
    const d = new Int16Array(8);
    const out = downsampleForSurface(d, g, 1);
    expect(out.data).toBe(d);
    expect(out.geom).toBe(g);
  });
});
