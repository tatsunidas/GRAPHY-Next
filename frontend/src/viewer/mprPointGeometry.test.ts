import { describe, expect, it } from "vitest";
import { isInsideVolume, isOnSection, stepAlong } from "./mprPointGeometry";

// 面内 0.5 × 0.8 mm、奥行き 3 mm。X 軸まわりに 20 度傾いた体積。
const c = Math.cos((20 * Math.PI) / 180), s = Math.sin((20 * Math.PI) / 180);
const g = { direction: [1, 0, 0, 0, c, s, 0, -s, c], spacing: [0.5, 0.8, 3], dimensions: [10, 10, 5] };

describe("stepAlong", () => {
  it("軸の向きならその軸の間隔（傾いた体積でも）", () => {
    expect(stepAlong(g, [1, 0, 0])).toBeCloseTo(0.5);
    expect(stepAlong(g, [0, -s, c])).toBeCloseTo(3);
    expect(stepAlong(g, [0, -2 * s, 2 * c])).toBeCloseTo(3);
  });
});

describe("isOnSection", () => {
  it("半断面の間隔以内だけ", () => {
    expect(isOnSection([5, 5, 11.5], [0, 0, 10], [0, 0, 1], 3)).toBe(true);
    expect(isOnSection([5, 5, 11.6], [0, 0, 10], [0, 0, 1], 3)).toBe(false);
    expect(isOnSection([5, 5, 8.4], [0, 0, 10], [0, 0, -1], 3)).toBe(false);
  });
  it("法線や間隔が無ければ出さない", () => {
    expect(isOnSection([0, 0, 0], [0, 0, 0], [0, 0, 0], 3)).toBe(false);
    expect(isOnSection([0, 0, 0], [0, 0, 0], [0, 0, 1], NaN)).toBe(false);
  });
});

describe("isInsideVolume", () => {
  const origin = [100, 200, 300];
  it("傾いた体積の中と外", () => {
    const at = (i: number, j: number, k: number) => [100 + i * 0.5, 200 + j * 0.8 * c - k * 3 * s, 300 + j * 0.8 * s + k * 3 * c] as [number, number, number];
    expect(isInsideVolume(g, origin, at(9.4, 0, 4.4))).toBe(true);
    expect(isInsideVolume(g, origin, at(9.6, 0, 0))).toBe(false);
    expect(isInsideVolume(g, origin, at(0, 0, 4.6))).toBe(false);
  });
});
