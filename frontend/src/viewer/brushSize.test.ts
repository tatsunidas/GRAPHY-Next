import { describe, expect, it } from "vitest";
import { brushBounds, isInBounds, stepDiameter } from "./brushSize";

describe("brushSize", () => {
  it("下限は 1 画素、上限は画像の長い辺（mm）。間隔が無ければ画素", () => {
    expect(brushBounds({ cols: 512, rows: 512, spacing: { col: 0.78125, row: 0.78125 } })).toEqual({ min: 0.8, max: 400, unit: "mm" });
    expect(brushBounds({ cols: 640, rows: 480, spacing: null })).toEqual({ min: 1, max: 640, unit: "px" });
  });
  it("範囲の外と数でない値は受けない", () => {
    const b = { min: 0.8, max: 400, unit: "mm" as const };
    expect([0.8, 400, 0.7, 401, Number.NaN].map((v) => isInBounds(v, b))).toEqual([true, true, false, false, false]);
  });
  it("[ ] は約 1.2 倍ずつで、小さい径でも動き、範囲で止まる", () => {
    const b = { min: 0.1, max: 400, unit: "mm" as const };
    expect(stepDiameter(50, 1, b)).toBe(60);
    expect(stepDiameter(60, -1, b)).toBe(50);
    expect(stepDiameter(0.2, 1, b)).toBe(0.3);
    expect(stepDiameter(0.2, -1, b)).toBe(0.1);
    expect(stepDiameter(390, 1, b)).toBe(400);
  });
});
