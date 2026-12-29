/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";
import { affineOf, sliceIndexOf, thinPath, toCanvas, toImage, voxelVolumeMm3, type AiGrid, type StackPlane } from "./aiSegGeometry";

// 列 4・行 3（正方でない）、画素も横 0.5 × 縦 0.8 mm
const grid: AiGrid = { dims: [4, 3, 3], spacing: [0.5, 0.8, 2.5], ipp: [-10, -20, 5], iop: [1, 0, 0, 0, 1, 0], sliceStep: [0, 0, 2.5] };
const plane = (k: number, over: Partial<StackPlane> = {}): StackPlane => ({
  imagePositionPatient: [-10, -20, 5 + 2.5 * k],
  rowCosines: [1, 0, 0],
  columnCosines: [0, 1, 0],
  columnPixelSpacing: 0.5,
  rowPixelSpacing: 0.8,
  columns: 4,
  rows: 3,
  ...over,
});

describe("sliceIndexOf", () => {
  it("格子の何枚目かを位置から決める（並び順に依らない）", () => {
    expect([2, 0, 1].map((k) => sliceIndexOf(grid, plane(k)))).toEqual([2, 0, 1]);
  });
  it("行と列・縦横の間隔を入れ替えた画像は重ねない", () => {
    expect(sliceIndexOf(grid, plane(1, { columns: 3, rows: 4 }))).toBeNull();
    expect(sliceIndexOf(grid, plane(1, { columnPixelSpacing: 0.8, rowPixelSpacing: 0.5 }))).toBeNull();
    expect(sliceIndexOf(grid, plane(1, { rowCosines: [0, 1, 0], columnCosines: [1, 0, 0] }))).toBeNull();
  });
  it("面内のずれ・スライスの間・格子の外は重ねない", () => {
    expect(sliceIndexOf(grid, plane(1, { imagePositionPatient: [-9, -20, 7.5] }))).toBeNull();
    expect(sliceIndexOf(grid, plane(0, { imagePositionPatient: [-10, -20, 6.2] }))).toBeNull();
    expect(sliceIndexOf(grid, plane(3))).toBeNull();
  });
});

describe("画面との対応", () => {
  // 画面は右へ 90 度回し、1 mm = 10 px
  const worldToCanvas = ([x, y]: [number, number, number]) => [100 - (y + 20) * 10, 50 + (x + 10) * 10];
  it("回転していても、画像の座標へ戻る", () => {
    const m = affineOf(plane(0), 4, 3, worldToCanvas);
    // 画素 (3, 1) の中心 = world (-8.5, -19.2)
    const c = toCanvas(m, 3.5, 1.5);
    expect(c[0]).toBeCloseTo(worldToCanvas([-8.5, -19.2, 5])[0]);
    expect(c[1]).toBeCloseTo(worldToCanvas([-8.5, -19.2, 5])[1]);
    const back = toImage(m, c[0], c[1]);
    expect(back[0]).toBeCloseTo(3.5);
    expect(back[1]).toBeCloseTo(1.5);
  });
});

it("1 ボクセルの体積はスライスの法線方向の間隔を使う", () => {
  expect(voxelVolumeMm3(grid)).toBeCloseTo(1.0);
  expect(voxelVolumeMm3({ ...grid, sliceStep: [0, 1.5, 2.5] })).toBeCloseTo(1.0);
});

it("長いなぞりは両端を残して間引く", () => {
  const path = Array.from({ length: 101 }, (_, i) => i);
  const t = thinPath(path, 5);
  expect(t).toEqual([0, 25, 50, 75, 100]);
  expect(thinPath([1, 2], 5)).toEqual([1, 2]);
});
