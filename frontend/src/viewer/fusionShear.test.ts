/*
 * 傾いて撮られた前景（スライスごとに面内がずれる）・不均一な間隔・逆順の重ね合わせ。
 * 前景の値を患者座標の 1 次式にするので、位置の取り違えはそのまま数値のずれになる。
 */
import { describe, expect, it } from "vitest";
import {
  computeFusionPixel,
  computeFusionSlice,
  prepareFusionSlice,
  sliceShifts,
  type BackgroundSliceMeta,
  type FusionVolume,
} from "./fusionEngine";
import { computeFusionSliceLegacy } from "./fusionEngineLegacy.testutil";
import { fusionSliceIndices, fusionTransform, type FgSkeleton } from "./fusionGeometry";
import { foregroundValueAt, prepareSectionVolume } from "./mprFusionLayer";
import { seriesCenterFromDto } from "./crossPointRegistrySource";
import { planResample } from "./gpuResample/resamplePlan";
import type { Vec3 } from "./regTransform";

type Iop = FusionVolume["iop"];
const AXIAL: Iop = [1, 0, 0, 0, 1, 0];
const field = (x: number, y: number, z: number) => 10000 + 10 * x + 20 * y + 40 * z;

/** 法線の位置の順（本体の並び）に並べた、値が患者座標の 1 次式の前景。`shift` は z 1 mm あたりの面内のずれ。 */
function volume(zs: number[], shift: [number, number] = [0, 0], iop: Iop = AXIAL): FusionVolume {
  const cols = 40, rows = 40, sx = 2, sy = 2.5;
  const n = [iop[1] * iop[5] - iop[2] * iop[4], iop[2] * iop[3] - iop[0] * iop[5], iop[0] * iop[4] - iop[1] * iop[3]];
  const slices = zs.map((z) => {
    const ipp: Vec3 = [-40 + shift[0] * z, -50 + shift[1] * z, z];
    const pixels = new Float32Array(cols * rows);
    for (let j = 0; j < rows; j++)
      for (let i = 0; i < cols; i++) {
        const p = [0, 1, 2].map((a) => ipp[a] + i * sx * iop[a] + j * sy * iop[3 + a]);
        pixels[j * cols + i] = field(p[0], p[1], p[2]);
      }
    return { ipp, pixels, slope: 1, intercept: 0 };
  });
  const w = (p: Vec3) => p[0] * n[0] + p[1] * n[1] + p[2] * n[2];
  slices.sort((a, b) => w(a.ipp) - w(b.ipp));
  return { iop, pixelSpacingCol: sx, pixelSpacingRow: sy, cols, rows, slices };
}

const bgAt = (z: number): BackgroundSliceMeta => ({ iop: AXIAL, ipp: [-20, -20, z], pixelSpacingCol: 1, pixelSpacingRow: 1, cols: 40, rows: 40 });

/** 背景の全画素で、値と式の差の最大。前景の外があれば失敗。 */
function worst(values: Float32Array, bg: BackgroundSliceMeta): number {
  let m = 0;
  for (let y = 0; y < bg.rows; y++)
    for (let x = 0; x < bg.cols; x++) {
      const v = values[y * bg.cols + x];
      expect(Number.isFinite(v)).toBe(true);
      m = Math.max(m, Math.abs(v - field(bg.ipp[0] + x, bg.ipp[1] + y, bg.ipp[2])));
    }
  return m;
}

const uniform = Array.from({ length: 21 }, (_, k) => -20 + 2 * k);
const uneven = [-20, -18, -16, -12, -5, 3, 4, 12, 20];
const TOL = 0.05; // float32 の保存の丸め

describe("傾いた前景", () => {
  it.each([
    ["+y", uniform, [0, 0.36] as [number, number]],
    ["-y", uniform, [0, -0.36] as [number, number]],
    ["x と y", uniform, [0.5, -0.4] as [number, number]],
    ["不均一な間隔", uneven, [0.3, 0.36] as [number, number]],
    ["体軸の逆順に並べて渡した元データ", [...uniform].reverse(), [0, 0.36] as [number, number]],
  ])("%s: 患者座標の値になる（古い式はずれる）", (_name, zs, shift) => {
    const fg = volume(zs, shift);
    const bg = bgAt(5.3);
    expect(worst(computeFusionSlice(fg, bg), bg)).toBeLessThan(TOL);
    // 負例: 先頭スライスの位置だけを使う古い式
    expect(worst(computeFusionSliceLegacy(fg, bg), bg)).toBeGreaterThan(20);
  });

  it("法線が患者の -z を向く前景（列の向きが逆）", () => {
    const fg = volume(uniform, [0, 0.36], [1, 0, 0, 0, -1, 0]);
    // 列が -y に進むので、背景は前景が覆う y に置く
    const bg: BackgroundSliceMeta = { ...bgAt(5.3), ipp: [-20, -110, 5.3] };
    expect(worst(computeFusionSlice(fg, bg), bg)).toBeLessThan(TOL);
    expect(worst(computeFusionSliceLegacy(fg, bg), bg)).toBeGreaterThan(20);
  });

  it("1 画素版は全画素でビット一致し、MPR・Slicer の断面の値と一致する", () => {
    const fg = volume(uneven, [0.3, -0.4]);
    const section = prepareSectionVolume(fg)!;
    for (const z of [-19.5, -8, 3.5, 17]) {
      const bg = bgAt(z);
      const all = computeFusionSlice(fg, bg);
      const ctx = prepareFusionSlice(fg, bg)!;
      for (let y = 0; y < bg.rows; y++)
        for (let x = 0; x < bg.cols; x++) {
          const v = all[y * bg.cols + x];
          expect(Object.is(Math.fround(computeFusionPixel(ctx, x, y)), v)).toBe(true);
          expect(Math.abs(foregroundValueAt(section, [bg.ipp[0] + x, bg.ipp[1] + y, z], null) - v)).toBeLessThan(TOL);
        }
    }
  });

  it("GPU の計画は傾いた前景を受けない", () => {
    expect(() => planResample(volume(uniform, [0, 0.36]), bgAt(0))).toThrow();
    expect(() => planResample(volume(uniform), bgAt(0))).not.toThrow();
  });
});

describe("傾いていない前景は古い式とビット一致", () => {
  const tilted: Iop = [1, 0, 0, 0, 0.93969262, 0.34202014];
  // 斜めの断面: 法線の向きに等間隔（IPP は小数 6 桁で書かれる）
  const oblique = (): FusionVolume => {
    const base = volume(uniform, [0, 0], tilted);
    const n = [0, -0.34202014, 0.93969262];
    const slices = base.slices.map((s, k) => ({ ...s, ipp: [0, 1, 2].map((a) => Number(([-40, -50, -20][a] + 2 * k * n[a]).toFixed(6))) as Vec3 }));
    return { ...base, slices };
  };
  it.each([
    ["等間隔", volume(uniform)],
    ["不均一", volume(uneven)],
    ["斜めの断面（IPP の丸めあり）", oblique()],
  ])("%s", (_name, fg) => {
    expect(sliceShifts(fg)).toBeNull();
    for (const z of [-19, 0.7, 11, 19]) {
      const bg = bgAt(z);
      const a = computeFusionSlice(fg, bg), b = computeFusionSliceLegacy(fg, bg);
      expect(Buffer.from(a.buffer).equals(Buffer.from(b.buffer))).toBe(true);
    }
  });
});

describe("読むスライスの選び方", () => {
  // 近傍の幅は max(先頭の間隔×2, 10) mm。40 mm の空きを挟む
  const wPos = [0, 1, 2, 42, 43];
  it("空きの中の断面でも、挟む 2 枚を読む", () => {
    const picked = fusionSliceIndices(wPos, 11, 0, 11, 11);
    expect(picked).toEqual(expect.arrayContaining([2, 3]));
    // 負例: 近傍だけの古い選び方は、空きの向こうを読まない
    expect(wPos.map((w, i) => [w, i]).filter(([w]) => Math.abs(w - 11) <= 10).map(([, i]) => i)).not.toContain(3);
  });
  it("背景が傾いて法線の位置が広がるときは、その範囲をすべて読む", () => {
    const even = Array.from({ length: 50 }, (_, k) => 2 * k);
    const picked = fusionSliceIndices(even, 50, 0, 10, 90);
    expect(picked[0]).toBeLessThanOrEqual(5);
    expect(picked[picked.length - 1]).toBeGreaterThanOrEqual(45);
    expect(picked).toEqual(Array.from({ length: picked.length }, (_, i) => picked[0] + i));
  });
  it("等間隔で平行な背景は、近傍の幅だけ（これまでと同じ）", () => {
    const even = Array.from({ length: 50 }, (_, k) => 2 * k);
    expect(fusionSliceIndices(even, 50.5, 0, 50.5, 50.5)).toEqual(even.flatMap((w, i) => (Math.abs(w - 50.5) <= 10 ? [i] : [])));
  });
});

describe("手動の回転の中心", () => {
  const skeleton = (fg: FusionVolume): FgSkeleton => ({ ...fg, zSpatialByZ: new Map(fg.slices.map((s, i) => [i, s.ipp])) });
  it.each([[[0, 0] as [number, number]], [[0.5, 0.36] as [number, number]]])("ずれ %s: 記録の再生に使う中心と同じ点が動かない", (shift) => {
    const fg = volume(uniform, shift);
    const center = seriesCenterFromDto({
      imageOrientationPatient: fg.iop, zSpatial: fg.slices.map((s, z) => ({ z, imagePositionPatient: s.ipp })),
      imageWidth: fg.cols, imageHeight: fg.rows, pixelSpacingCol: fg.pixelSpacingCol, pixelSpacingRow: fg.pixelSpacingRow,
    } as never)!;
    const xf = fusionTransform(skeleton(fg), { tx: 0, ty: 0, tz: 0, rx: 10, ry: 20, rz: 30 }, null)!;
    const out: Vec3 = [0, 0, 0];
    xf.mapPoint(center[0], center[1], center[2], out);
    for (let a = 0; a < 3; a++) expect(out[a]).toBeCloseTo(center[a], 9);
  });
});
