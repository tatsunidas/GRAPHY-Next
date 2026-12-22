import { describe, expect, it } from "vitest";
import { unionOnStack, type PaintedPart } from "./morphUnion";

const STACK = ["a", "b", "c"];
const painted = (sourceIds: string[], on: Array<[number, number]>, cols = 2): PaintedPart => ({
  sourceIds, cols, rows: 2,
  isFg: (s, i) => on.some(([os, oi]) => os === s && oi === i),
});

describe("unionOnStack", () => {
  it("塗りと図形を、画像の対応で 1 つに合わせる", () => {
    const out = unionOnStack(STACK, 2, 2,
      [painted(STACK, [[0, 0]]), painted(["b", "c"], [[0, 1], [1, 2]])],
      [{ refImageId: "c", fg: Uint8Array.of(0, 0, 0, 1) }]);
    expect(Array.from(out as Uint8Array)).toEqual([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 1]);
  });
  it("別の並びの塗り・図形、大きさの違う塗りは断る", () => {
    expect(unionOnStack(STACK, 2, 2, [painted(["x", "y"], [[0, 0]])], [])).toBe("series");
    expect(unionOnStack(STACK, 2, 2, [painted(STACK, [], 3)], [])).toBe("series");
    expect(unionOnStack(STACK, 2, 2, [], [{ refImageId: "x", fg: new Uint8Array(4) }])).toBe("series");
  });
});
