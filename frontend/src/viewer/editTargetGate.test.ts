import { describe, expect, it } from "vitest";
import { isEditAllowedOnViewport, paintStartOf } from "./editTargetGate";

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

describe("paintStartOf", () => {
  it("ブラシと Scissors の塗りは、塗り先を用意（無ければ作る）してから描く", () => {
    expect(paintStartOf("brush", "fill")).toBe("paint");
    expect(paintStartOf("brush", "erase")).toBe("paint");
    expect(paintStartOf("scissors", "fill")).toBe("paint");
  });
  it("消しゴムと Scissors の消去は、塗り先を作らない", () => {
    expect(paintStartOf("eraser", "fill")).toBe("erase");
    expect(paintStartOf("scissors", "erase")).toBe("erase");
  });
  it("Wand・Level Sets はツール自身が用意する", () => {
    expect(paintStartOf("wand", "fill")).toBe("self");
    expect(paintStartOf("levelset", "erase")).toBe("self");
  });
});
