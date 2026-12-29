/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";
import type { AiGrid } from "./aiSegGeometry";
import { distanceToSection, isAlignedSection, paintSection, voxelFromWorld, type Section, type Vec3 } from "./mprMaskGeometry";

const c = Math.cos(Math.PI / 6), s = Math.sin(Math.PI / 6);
/** 面内で 30 度回り、体軸方向にせん断のある格子。 */
const grid: AiGrid = {
  dims: [8, 6, 5], spacing: [0.5, 0.8, 2.5], ipp: [-10, -20, 5],
  iop: [c, s, 0, -s, c, 0], sliceStep: [0, 0.4, 2.5],
};
const worldOf = (i: number, j: number, k: number): Vec3 =>
  [0, 1, 2].map((q) => grid.ipp[q] + grid.iop[q] * 0.5 * i + grid.iop[3 + q] * 0.8 * j + grid.sliceStep[q] * k) as Vec3;
/** 中心が w の断面。 */
const through = (w: Vec3, du: Vec3, dv: Vec3, x: number, y: number): Section => ({
  origin: [0, 1, 2].map((q) => w[q] - x * du[q] - y * dv[q]) as Vec3, du, dv,
});
const at = (sec: Section, x: number, y: number) => [0, 1, 2].map((q) => sec.origin[q] + x * sec.du[q] + y * sec.dv[q]);

describe("voxelFromWorld", () => {
  it("どの向きの断面で指した点も、同じ画素に届く", () => {
    const w = worldOf(3, 2, 4);
    for (const [du, dv] of [
      [[0.4, 0, 0], [0, 0.4, 0]],
      [[0, 0.4, 0], [0, 0, -0.4]],
      [[0.3, 0, 0.2], [0, 0.4, 0]],
    ] as [Vec3, Vec3][]) {
      const got = voxelFromWorld(grid)(at(through(w, du, dv, 57, 31), 57, 31));
      [3, 2, 4].forEach((v, a) => expect(got[a]).toBeCloseTo(v, 9));
    }
  });
  it("向きの行列を入れ替えると違う画素になる", () => {
    const [a, b, c2, d, e, f] = grid.iop;
    const got = voxelFromWorld({ ...grid, iop: [a, d, c2, b, e, f] })(worldOf(3, 2, 4));
    expect(Math.hypot(got[0] - 3, got[1] - 2)).toBeGreaterThan(0.5);
  });
});

describe("isAlignedSection", () => {
  const straight: AiGrid = { ...grid, iop: [1, 0, 0, 0, 1, 0], sliceStep: [0, 0, 2.5] };
  it("格子の軸に沿う断面だけ true", () => {
    expect(isAlignedSection(straight, { origin: [0, 0, 0], du: [1, 0, 0], dv: [0, 0, -1] })).toBe(true);
    expect(isAlignedSection(straight, { origin: [0, 0, 0], du: [1, 0, 0.2], dv: [0, 1, 0] })).toBe(false);
    // 面は同じでも、面内で回っていれば箱は置けない
    expect(isAlignedSection(grid, { origin: [0, 0, 0], du: [1, 0, 0], dv: [0, 1, 0] })).toBe(false);
  });
});

describe("paintSection", () => {
  const straight: AiGrid = { dims: [4, 3, 2], spacing: [1, 1, 2], ipp: [0, 0, 0], iop: [1, 0, 0, 0, 1, 0], sliceStep: [0, 0, 2] };
  const mask = new Uint8Array(24);
  mask[(1 * 3 + 2) * 4 + 1] = 1; // i=1, j=2, k=1
  const paint = (sec: Section) => {
    const rgba = new Uint8ClampedArray(6 * 4 * 4);
    paintSection(rgba, 6, 4, sec, straight, mask, [9, 9, 9, 9]);
    return Array.from({ length: 24 }, (_, i) => (rgba[i * 4] ? i : -1)).filter((i) => i >= 0);
  };
  it("3 方向の断面で、同じ画素が正しい位置に出る", () => {
    // 画面の 1 画素 = 1 mm、画素の中心が整数の位置
    expect(paint({ origin: [-0.5, -0.5, 2], du: [1, 0, 0], dv: [0, 1, 0] })).toEqual([2 * 6 + 1]); // 体軸断面 (x=1, y=2)
    expect(paint({ origin: [1, -0.5, -0.25], du: [0, 1, 0], dv: [0, 0, 1] })).toEqual([1 * 6 + 2, 2 * 6 + 2]); // y=2, z=1.25・2.25
    expect(paint({ origin: [-0.5, 2, -0.25], du: [1, 0, 0], dv: [0, 0, 1] })).toEqual([1 * 6 + 1, 2 * 6 + 1]);
  });
  it("マスクの無い断面には出ない", () => {
    expect(paint({ origin: [-0.5, -0.5, 0], du: [1, 0, 0], dv: [0, 1, 0] })).toEqual([]);
    expect(distanceToSection({ origin: [0, 0, 0], du: [1, 0, 0], dv: [0, 1, 0] }, [1, 1, 2])).toBeCloseTo(2);
  });
});
