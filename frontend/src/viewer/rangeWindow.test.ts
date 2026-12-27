import { describe, expect, it } from "vitest";

import { autoWindowFromScalars } from "./autoWindow";
import type { ImageRect } from "./overlayPlacement";
import { pixelsInBox, regionWindow } from "./rangeWindow";

// 4×3 の画像。値は行*10+列。
const values = Array.from({ length: 12 }, (_, i) => Math.floor(i / 4) * 10 + (i % 4));
const rect: ImageRect = { left: 100, top: 50, width: 40, height: 30, linear: [1, 0, 0, 1] };

describe("pixelsInBox", () => {
  it("画素の中心が矩形に入るものだけ。ドラッグの向きは問わない", () => {
    const box = { x0: 111, y0: 61, x1: 129, y1: 79 };
    expect(pixelsInBox(values, 4, 3, rect, box)).toEqual([11, 12, 21, 22]);
    expect(pixelsInBox(values, 4, 3, rect, { x0: box.x1, y0: box.y1, x1: box.x0, y1: box.y0 })).toEqual([11, 12, 21, 22]);
  });
  it("画像の外だけを囲むと空", () => {
    expect(pixelsInBox(values, 4, 3, rect, { x0: 0, y0: 0, x1: 90, y1: 40 })).toEqual([]);
  });
  it("左右反転と 90 度回転を追う", () => {
    // 反転: 列 0 が右端。
    expect(pixelsInBox(values, 4, 3, { ...rect, left: 140, linear: [-1, 0, 0, 1] }, { x0: 131, y0: 50, x1: 139, y1: 60 })).toEqual([0]);
    // 90 度: 列が下へ、行が左へ。
    const rot: ImageRect = { left: 100, top: 50, width: 40, height: 30, linear: [0, 1, -1, 0] };
    expect(pixelsInBox(values, 4, 3, rot, { x0: 91, y0: 51, x1: 99, y1: 59 })).toEqual([0]);
    expect(pixelsInBox(values, 4, 3, rot, { x0: 71, y0: 81, x1: 79, y1: 89 })).toEqual([23]);
  });
});

describe("regionWindow", () => {
  it("「自動」と同じ式", () => {
    const v = [11, 12, 21, 22];
    expect(regionWindow(v)).toEqual(autoWindowFromScalars(v));
  });
  it("一様な範囲は、その値を中心にした最小の幅（整数は 1）", () => {
    expect(regionWindow([7, 7, 7])).toEqual({ center: 7, width: 1 });
    expect(regionWindow([0.25])!.center).toBe(0.25);
    expect(regionWindow([0.25])!.width).toBeGreaterThan(0);
    expect(regionWindow([0.25])!.width).toBeLessThan(1e-6);
  });
  it("余白は数えない。値のある画素が無ければ null", () => {
    expect(regionWindow([-2000, 10, 20], { lo: -2000, hi: -2000 })).toEqual({ center: 15, width: 10 });
    expect(regionWindow([-2000], { lo: -2000, hi: -2000 })).toBeNull();
    expect(regionWindow([NaN])).toBeNull();
    expect(regionWindow([])).toBeNull();
  });
});
