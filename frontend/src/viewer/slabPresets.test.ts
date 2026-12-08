import { describe, expect, it } from "vitest";
import { SLAB_MIN_MM, clampSlabThickness, cornerstoneSlabThickness } from "./slabPresets";

describe("cornerstoneSlabThickness", () => {
  it("全幅 mm の半分を渡す（cornerstone は片側の幅として扱うため）", () => {
    expect(cornerstoneSlabThickness(10)).toBe(5);
    expect(cornerstoneSlabThickness(1)).toBe(0.5);
    expect(cornerstoneSlabThickness(20)).toBe(10);
  });
  it("受理する最小の厚みでも cornerstone の下限 0.1 を下回らない", () => {
    expect(cornerstoneSlabThickness(clampSlabThickness(SLAB_MIN_MM))).toBeGreaterThanOrEqual(0.1);
    expect(cornerstoneSlabThickness(clampSlabThickness(0))).toBeGreaterThanOrEqual(0.1);
  });
});
