import { describe, expect, it } from "vitest";
import { voxelToWorld, type LabelVolume, type VolumeGeom } from "../viewer/labelVolume";
import { maskToDisplayGrid } from "./maskToDisplayGrid";

const I = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const geom = (dims: [number, number, number], spacing: [number, number, number], origin: [number, number, number], direction = I): VolumeGeom => ({ dims, spacing, origin, direction });
const lv = (g: VolumeGeom, on: (i: number, j: number, k: number) => boolean): LabelVolume => {
  const [nx, ny, nz] = g.dims;
  const data = new Uint8Array(nx * ny * nz);
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) if (on(i, j, k)) data[(k * ny + j) * nx + i] = 2;
  return { geom: g, data, voxelMm3: g.spacing[0] * g.spacing[1] * g.spacing[2] };
};
const idx = (g: VolumeGeom, i: number, j: number, k: number) => (k * g.dims[1] + j) * g.dims[0] + i;

describe("maskToDisplayGrid", () => {
  it("同じ格子は 0/1 にして複製する（元は変えない）", () => {
    const g = geom([4, 3, 2], [1, 1, 1], [0, 0, 0]);
    const m = lv(g, (i) => i === 1);
    const out = maskToDisplayGrid(m, g);
    expect(out).not.toBe(m.data);
    expect(Array.from(out).filter((v) => v === 2)).toHaveLength(0);
    expect(Array.from(out).reduce((s, v) => s + v, 0)).toBe(6);
    expect(m.data[idx(g, 1, 0, 0)]).toBe(2);
  });

  it("粗い格子から細かい格子へ: 同じ患者座標のボクセルが立つ。範囲外は 0", () => {
    const coarse = geom([4, 4, 4], [2, 2, 2], [0, 0, 0]);
    const fine = geom([10, 10, 10], [1, 1, 1], [-3, -3, -3]);
    const m = lv(coarse, (i, j, k) => i === 1 && j === 1 && k === 1);
    const out = maskToDisplayGrid(m, fine);
    for (let k = 0; k < 10; k++) for (let j = 0; j < 10; j++) for (let i = 0; i < 10; i++) {
      const w = voxelToWorld(fine, i, j, k);
      // 粗いボクセル (1,1,1) の中心は (2,2,2)、半幅 1 mm → [1,3) の最寄り丸め
      const inside = [0, 1, 2].every((a) => Math.round(w[a] / 2) === 1);
      expect(out[idx(fine, i, j, k)]).toBe(inside ? 1 : 0);
    }
    expect(Array.from(out).reduce((s, v) => s + v, 0)).toBeGreaterThan(0);
  });

  it("不等間隔の補間格子（z の間隔が違う）でも、ROI の範囲内の面すべてに立つ", () => {
    const src = geom([3, 3, 4], [1, 1, 3], [0, 0, 0]); // z=0,3,6,9
    const disp = geom([3, 3, 10], [1, 1, 1], [0, 0, 0]); // z=0..9
    const m = lv(src, (i, j) => i === 1 && j === 1);
    const out = maskToDisplayGrid(m, disp);
    for (let k = 0; k < 10; k++) expect(out[idx(disp, 1, 1, k)]).toBe(1);
  });

  it("斜めの向き: 30° 回した格子でも患者座標で一致する", () => {
    const c = Math.cos(Math.PI / 6), s = Math.sin(Math.PI / 6);
    const rot = [c, -s, 0, s, c, 0, 0, 0, 1];
    const a = geom([9, 9, 3], [1, 1, 1], [5, 5, 0], rot);
    const b = geom([9, 9, 3], [1, 1, 1], [5, 5, 0], rot);
    const m = lv(a, (i, j, k) => i === 4 && j === 4 && k === 1);
    const shifted = maskToDisplayGrid(m, { ...b, origin: [5, 5 + 0.2, 0] });
    expect(shifted[idx(b, 4, 4, 1)]).toBe(1); // 0.2 mm のずれは最寄りの丸めで同じボクセル
    const far = maskToDisplayGrid(m, { ...b, origin: [5, 5 + 1, 0] });
    expect(Array.from(far).reduce((t, v) => t + v, 0)).toBe(1);
    expect(far[idx(b, 4, 4, 1)]).toBe(0);
  });
});
