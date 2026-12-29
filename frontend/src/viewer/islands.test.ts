import { describe, expect, it } from "vitest";
import { chooseIslands, keptForeground, labelIslands, neighborOffsets } from "./islands";

/** 1 行の中に長さ指定の塊を、1 画素の間を空けて置く。 */
const line = (...lengths: number[]) => {
  const v = lengths.flatMap((n) => [...new Array<number>(n).fill(1), 0]);
  return { fg: Uint8Array.from(v), cols: v.length, rows: 1, depth: 1 };
};

describe("islands", () => {
  it("近傍の数。2D は 4・8・8", () => {
    expect([6, 18, 26].map((c) => neighborOffsets(c as 6, "3d").length)).toEqual([6, 18, 26]);
    expect([6, 18, 26].map((c) => neighborOffsets(c as 6, "2d").length)).toEqual([4, 8, 8]);
  });
  it("しきい値より小さい島だけ消し、ちょうどは残す（0.25 mm² の画素で 10 mm²）", () => {
    const islands = labelIslands(line(38, 40, 42), "2d", 26, () => 0.25);
    const c = chooseIslands(islands, { kind: "min", min: 10 });
    expect(c.keep).toEqual([false, true, true]);
    expect([c.removed, c.removedVoxels, c.kept, c.keptVoxels]).toEqual([1, 38, 2, 82]);
  });
  it("最大と同じ大きさの島は全部残す", () => {
    const src = line(3, 5, 5);
    const islands = labelIslands(src, "3d", 6);
    const c = chooseIslands(islands, { kind: "largest" });
    expect(c.keep).toEqual([false, true, true]);
    expect(keptForeground(islands.labels, c.keep).reduce((a, b) => a + b, 0)).toBe(10);
  });
  it("辺・角で接する塊の数は連結で変わる", () => {
    // 2×2×2 の (0,0,0) と (1,1,0)＝辺、(0,0,0) と (1,1,1)＝角
    const at = (...idx: number[]) => {
      const fg = new Uint8Array(8);
      idx.forEach((i) => (fg[i] = 1));
      return { fg, cols: 2, rows: 2, depth: 2 };
    };
    const n = (src: ReturnType<typeof at>) => ([6, 18, 26] as const).map((c) => labelIslands(src, "3d", c).sizes.length);
    expect(n(at(0, 3))).toEqual([2, 1, 1]);
    expect(n(at(0, 7))).toEqual([2, 2, 1]);
  });
  it("隣のスライスは、番号ではなく奥行きの順でつなぐ", () => {
    const src = { fg: Uint8Array.from([1, 1, 0]), cols: 1, rows: 1, depth: 3 };
    expect(labelIslands(src, "3d", 6).sizes.length).toBe(1);
    // 番号 0 と 1 の間に番号 2 がある並びでは、別の島。
    expect(labelIslands({ ...src, order: [0, 2, 1] }, "3d", 6).sizes.length).toBe(2);
  });
  it("スライスの幅が違えば、同じ画素数でも体積が違う", () => {
    const src = { fg: Uint8Array.from([1, 0, 1]), cols: 1, rows: 1, depth: 3 };
    const islands = labelIslands(src, "3d", 6, (s) => [1, 2, 3][s]);
    expect(chooseIslands(islands, { kind: "min", min: 2 }).keep).toEqual([false, true]);
  });
});
