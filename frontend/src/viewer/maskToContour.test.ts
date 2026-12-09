/* 塗り → 輪郭: 塗り直して元と同じ画素に戻ること。直線の辺が半画素ずれると 1 列まるごと欠けるので、矩形も見る。 */
import { describe, expect, it } from "vitest";
import { contoursOfMask } from "./maskToContour";
import { fillPolygonsEvenOdd, type Pt } from "./maskContour";

const W = 64, H = 48;
const make = (inside: (x: number, y: number) => boolean) => {
  const m = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (inside(x, y)) m[y * W + x] = 1;
  return m;
};
const rect = (x: number, y: number, x0: number, x1: number, y0: number, y1: number) => x >= x0 && x <= x1 && y >= y0 && y <= y1;

const refill = (m: Uint8Array) => {
  const s = contoursOfMask(m, W, H);
  const out = new Uint8Array(W * H);
  for (const c of s.contours) {
    const one = fillPolygonsEvenOdd([c as Pt[]], W, H);
    for (let i = 0; i < out.length; i++) if (one[i]) out[i] = 1;
  }
  return { ...s, out };
};

const SHAPES: Array<[string, Uint8Array, number]> = [
  ["矩形（幅 30 × 高さ 20）", make((x, y) => rect(x, y, 15, 44, 20, 39)), 1],
  ["斜めの帯", make((x, y) => y >= 5 && y <= 40 && Math.abs(x - (10 + y * 0.6)) <= 6), 1],
  ["円", make((x, y) => (x - 30) ** 2 + (y - 24) ** 2 <= 15 ** 2), 1],
  ["L 字", make((x, y) => rect(x, y, 10, 40, 30, 40) || rect(x, y, 10, 20, 8, 40)), 1],
  ["離れた 2 塊", make((x, y) => rect(x, y, 5, 14, 5, 14) || rect(x, y, 30, 50, 20, 40)), 2],
  ["画像の端に接する", make((x, y) => rect(x, y, 0, 12, 0, 9) || rect(x, y, W - 8, W - 1, H - 6, H - 1)), 2],
  ["1 画素", make((x, y) => x === 7 && y === 9), 1],
];

describe("contoursOfMask", () => {
  it.each(SHAPES)("%s: 塊の数どおりの輪郭ができ、塗り直すと同じ画素に戻る", (_n, m, parts) => {
    const r = refill(m);
    expect(r.contours).toHaveLength(parts);
    expect(r.holes).toBe(0);
    expect([...m.keys()].filter((i) => m[i] !== r.out[i])).toEqual([]);
  });

  it("穴は輪郭にせず数える（外周だけが残り、塗り直すと穴が埋まる）", () => {
    const m = make((x, y) => rect(x, y, 10, 40, 8, 38) && !rect(x, y, 20, 30, 18, 28));
    const r = refill(m);
    expect(r.contours).toHaveLength(1);
    expect(r.holes).toBe(1);
    expect(r.out[23 * W + 25]).toBe(1);
  });

  it("空なら何も返さない", () => {
    expect(contoursOfMask(new Uint8Array(W * H), W, H)).toEqual({ contours: [], holes: 0 });
  });
});
