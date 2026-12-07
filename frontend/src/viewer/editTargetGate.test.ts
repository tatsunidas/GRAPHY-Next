import { describe, expect, it } from "vitest";
import { isEditAllowedOnViewport } from "./editTargetGate";

describe("isEditAllowedOnViewport", () => {
  it("○が無い・消えている（null）ときは許す", () => {
    expect(isEditAllowedOnViewport(null, "vp-0")).toBe(true);
  });
  it("○がどのタイルにも載っていない（空）ときは許す", () => {
    expect(isEditAllowedOnViewport([], "vp-0")).toBe(true);
  });
  it("○がこのタイルに載っているときは許す", () => {
    expect(isEditAllowedOnViewport(["vp-0"], "vp-0")).toBe(true);
  });
  it("○が別のタイルにだけ載っているときは許さない（負例）", () => {
    expect(isEditAllowedOnViewport(["vp-10"], "vp-0")).toBe(false);
  });
  it("○が複数のタイルに載っていて、その中にこのタイルがあれば許す／無ければ許さない", () => {
    expect(isEditAllowedOnViewport(["vp-0", "vp-10"], "vp-10")).toBe(true);
    expect(isEditAllowedOnViewport(["vp-0", "vp-10"], "vp-3")).toBe(false);
  });
});
