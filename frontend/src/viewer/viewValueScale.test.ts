import { describe, expect, it } from "vitest";
import { rescaleValueSpaceState } from "./viewValueScale";

const base = { center: 10, width: 20, opacity: [{ value: 5, opacity: 0.2 }, { value: 15, opacity: 1 }], gradientOpacityMin: 0, gradientOpacityMax: 4 };

describe("rescaleValueSpaceState", () => {
  it("値は倍率を掛け、不透明度（0..1）は変えない", () => {
    const r = rescaleValueSpaceState(base, 0.5);
    expect(r.center).toBe(5);
    expect(r.width).toBe(10);
    expect(r.opacity).toEqual([{ value: 2.5, opacity: 0.2 }, { value: 7.5, opacity: 1 }]);
    expect(r.gradientOpacityMax).toBe(2);
  });
  it("倍率が不正（0・負・NaN）なら何も変えない", () => {
    for (const k of [0, -1, NaN, Infinity]) expect(rescaleValueSpaceState(base, k)).toBe(base);
  });
  it("往復（k → 1/k）で元に戻る", () => {
    const r = rescaleValueSpaceState(rescaleValueSpaceState(base, 6.8636e-4), 1 / 6.8636e-4);
    expect(r.center).toBeCloseTo(10, 9);
    expect(r.opacity![1].value).toBeCloseTo(15, 9);
  });
  it("opacity が無ければ null のまま", () => {
    expect(rescaleValueSpaceState({ ...base, opacity: null }, 2).opacity).toBeNull();
  });
});
