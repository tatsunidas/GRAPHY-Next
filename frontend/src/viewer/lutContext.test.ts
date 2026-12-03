import { describe, expect, it } from "vitest";
import { addHistogram, minMaxOf, widenRange } from "./lutContext";

describe("lutContext", () => {
  it("minMaxOf: 非有限を除き、空・全て非有限は null", () => {
    expect(minMaxOf([3, -2, NaN, 7, Infinity])).toEqual({ min: -2, max: 7 });
    expect(minMaxOf([])).toBeNull();
    expect(minMaxOf([NaN])).toBeNull();
  });
  it("addHistogram: 度数の合計 = 範囲内の個数。hi ちょうどは最後の階級。範囲外は数えない", () => {
    const counts = new Array<number>(4).fill(0);
    addHistogram(counts, [0, 0.99, 1, 1.5, 2, 3, 4, 4.0001, -1, NaN], 0, 4);
    expect(counts).toEqual([2, 2, 1, 2]); // [0,1) に 0・0.99、[1,2) に 1・1.5、[2,3) に 2、[3,4] に 3・4
    expect(counts.reduce((a, b) => a + b, 0)).toBe(7);
  });
  it("widenRange: 一様な画像は幅 1 に広げる", () => {
    expect(widenRange(5, 5)).toEqual([5, 6]);
    expect(widenRange(-1000, 3000)).toEqual([-1000, 3000]);
  });
});
