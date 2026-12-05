import { describe, expect, it } from "vitest";
import { scaleHistogram, scaleScalars } from "./volumeCalibration";

describe("scaleScalars", () => {
  it("Int16 を丸めずに Float32 へ換算し、元は書き換えない", () => {
    const src = Int16Array.from([0, 1000, 32000]);
    const out = scaleScalars(src, 6.8636e-4);
    expect(out).toBeInstanceOf(Float32Array);
    expect(out[1]).toBeCloseTo(0.68636, 5);
    expect(out[2]).toBeCloseTo(21.963, 2);
    expect(Array.from(src)).toEqual([0, 1000, 32000]);
  });
  it("Float32 でも元を書き換えない（キャッシュを二重に換算しない）", () => {
    const src = Float32Array.from([1, 2, 3]);
    const out = scaleScalars(src, 2);
    expect(Array.from(out)).toEqual([2, 4, 6]);
    expect(Array.from(src)).toEqual([1, 2, 3]);
    expect(out).not.toBe(src);
  });
  it("scale が 1・0・負・非有限なら何もしない（同じ配列）", () => {
    const src = Float32Array.from([1, 2]);
    for (const s of [1, 0, -2, NaN, Infinity]) expect(scaleScalars(src, s)).toBe(src);
  });
});

describe("scaleHistogram", () => {
  it("頻度はそのまま、範囲だけ scale 倍", () => {
    expect(scaleHistogram({ counts: [1, 2], min: 0, max: 100 }, 0.5)).toEqual({ counts: [1, 2], min: 0, max: 50 });
  });
  it("null と scale=1 はそのまま", () => {
    expect(scaleHistogram(null, 2)).toBeNull();
    const h = { counts: [1], min: 0, max: 1 };
    expect(scaleHistogram(h, 1)).toBe(h);
  });
});
