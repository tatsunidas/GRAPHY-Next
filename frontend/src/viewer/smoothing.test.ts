import { describe, expect, it } from "vitest";
import { smoothLabels, smoothingKernel, type SmoothInput } from "./smoothing";

const grid = (rows: string[], colSpacing = 1): SmoothInput => ({
  labels: Uint8Array.from(rows.join(""), (c) => (c === "." ? 0 : Number(c))),
  cols: rows[0].length, rows: rows.length, depth: 1, colSpacing, rowSpacing: 1,
});
const draw = (a: Uint8Array, cols: number) =>
  Array.from({ length: a.length / cols }, (_, y) => Array.from(a.subarray(y * cols, (y + 1) * cols), (v) => (v ? String(v) : ".")).join(""));

describe("smoothing", () => {
  it("中央値の近傍は、実寸の半径の楕円", () => {
    expect(smoothingKernel("median", 1, { col: 1, row: 1 }).offsets.length).toBe(5);
    expect(smoothingKernel("median", 1, { col: 0.5, row: 1 }).offsets.length).toBe(7);
  });
  it("孤立した点と 1 画素の穴が消える", () => {
    const src = grid([".......", ".111...", ".1.1.1.", ".111...", "......."]);
    // 角は 5 近傍のうち 3 が塗りなので残る。
    expect(draw(smoothLabels(src, "median", 1), 7)).toEqual([".......", ".111...", ".111...", ".111...", "......."]);
  });
  it("まとめて処理すると、隣り合う 2 つの境目にすき間ができない", () => {
    const src = grid(["11112222", "11121222", "11112222", "11112222"]);
    const out = draw(smoothLabels(src, "median", 1), 8);
    expect(out[1]).toBe("11112222");
    expect(out[2]).toBe("11112222");
  });
  it("大きさが画素より小さければ変わらない", () => {
    const src = grid([".1.", "1.1"]);
    for (const m of ["median", "gaussian"] as const) expect([...smoothLabels(src, m, 0.1)]).toEqual([...src.labels]);
  });
});
