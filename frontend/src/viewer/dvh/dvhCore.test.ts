/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";
import { makeVolume } from "../regGeometry";
import { computeDvh, cumulativeCurve, doseAtVolumePercent, voxelsAtLeast, type DvhContour } from "./dvhCore";

/** 画素の中心が整数 mm（1 mm 立方）。線量 = x + 100 z。 */
function grid(nx = 10, ny = 10, nz = 4) {
  const data = new Float32Array(nx * ny * nz);
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) data[(k * ny + j) * nx + i] = i + 100 * k;
  return makeVolume(data, [nx, ny, nz], [1, 0, 0, 0, 1, 0], [0, 0, 0], 1, 1, [0, 0, 1]);
}

const contour = (xy: number[][], z = 0, geometricType?: string): DvhContour => ({ points: xy.flatMap(([x, y]) => [x, y, z]), geometricType });
const square = (lo: number, hi: number, z = 0) => contour([[lo, lo], [hi, lo], [hi, hi], [lo, hi]], z);

describe("computeDvh", () => {
  it("counts voxel centres inside: square 9, diamond 13, sub-voxel 0", () => {
    expect(computeDvh(grid(), [square(0.4, 3.6)], 1).voxels).toBe(9);
    expect(computeDvh(grid(), [contour([[5, 2.8], [7.2, 5], [5, 7.2], [2.8, 5]])], 1).voxels).toBe(13);
    const none = computeDvh(grid(), [square(0.2, 0.8)], 1);
    expect(none.voxels).toBe(0);
    expect([none.min, none.max, none.mean, doseAtVolumePercent(none, 95)]).toEqual([null, null, null, null]);
  });

  it("gives the statistics of a known ramp", () => {
    // x = 1..4 の 4 列 × 2 行 × 2 面。
    const r = computeDvh(grid(), [0, 1].map((z) => contour([[0.5, 0.5], [4.5, 0.5], [4.5, 2.5], [0.5, 2.5]], z)));
    expect(r.voxels).toBe(16);
    expect(r.volumeMm3).toBe(16);
    expect([r.min, r.max, r.mean]).toEqual([1, 104, 52.5]);
    expect(doseAtVolumePercent(r, 100)).toBe(1);
    expect(doseAtVolumePercent(r, 50)).toBe(101);
    expect(doseAtVolumePercent(r, 0)).toBe(104);
    expect(voxelsAtLeast(r, 101)).toBe(8);
    expect(voxelsAtLeast(r, 105)).toBe(0);
    expect(cumulativeCurve(r, 104, 2)).toEqual([[0, 100], [52, 50], [104, 12.5]]);
    expect(r.partlyOutsideDose).toBe(false);
  });

  it("cuts holes and leaves empty slices empty", () => {
    const ring = [square(0.5, 5.5), square(1.5, 4.5)];
    expect(computeDvh(grid(), ring, 1).voxels).toBe(25 - 9);
    // z = 0, 1, 3 に輪郭（2 は無い）。厚みは最小の間隔 1。
    expect(computeDvh(grid(), [square(0.5, 2.5, 0), square(0.5, 2.5, 1), square(0.5, 2.5, 3)]).voxels).toBe(12);
  });

  it("uses the contour spacing as thickness when the dose grid is finer or coarser", () => {
    // 面の間隔 2 mm: z = 0 の面が z = -1..1（下端を含む）、z = 2 の面が 1..3。
    expect(computeDvh(grid(), [square(0.5, 2.5, 0), square(0.5, 2.5, 2)]).voxels).toBe(4 * 3);
  });

  it("works with a structure on a sagittal plane", () => {
    const sagittal: DvhContour = { points: [3, 0.5, 0.5, 3, 2.5, 0.5, 3, 2.5, 2.5, 3, 0.5, 2.5] };
    const r = computeDvh(grid(), [sagittal], 1);
    expect(r.voxels).toBe(4);
    expect([r.min, r.max]).toEqual([103, 203]);
  });

  it("flags a structure that leaves the dose grid", () => {
    const r = computeDvh(grid(), [square(7.5, 12)], 1);
    expect(r.partlyOutsideDose).toBe(true);
    expect(r.voxels).toBe(4);
  });

  it("ignores points and open lines, and needs a thickness for one plane", () => {
    expect(computeDvh(grid(), [contour([[1, 1], [2, 2], [3, 1]], 0, "OPEN_PLANAR")], 1).voxels).toBe(0);
    expect(() => computeDvh(grid(), [square(0.5, 2.5)])).toThrow(/sliceThicknessMm/);
  });
});
