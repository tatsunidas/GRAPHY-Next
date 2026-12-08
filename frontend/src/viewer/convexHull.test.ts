import { describe, expect, it } from "vitest";
import { convexHull } from "./convexHull";
import type { MorphInput } from "./morphology";

type P = [number, number];

function input(cols: number, rows: number, depth: number, on: Array<[number, number, number]>, z?: number[]): MorphInput {
  const fg = new Uint8Array(cols * rows * depth);
  for (const [x, y, k] of on) fg[(k * rows + y) * cols + x] = 1;
  return { fg, cols, rows, depth, colSpacing: 0.7, rowSpacing: 0.8, zPositions: z };
}
const square = (x0: number, y0: number, n: number, k = 0) =>
  Array.from({ length: n * n }, (_, i): [number, number, number] => [x0 + (i % n), y0 + ((i / n) | 0), k]);
const sum = (a: Uint8Array) => a.reduce((s, v) => s + v, 0);

/** 実装と別の方法の内外判定: 点から見た各点の向きの、最大の隙間が π 以下なら凸包の中か境界上。 */
function inHull(q: P, pts: P[]): boolean {
  const angles: number[] = [];
  for (const [x, y] of pts) {
    const dx = x - q[0], dy = y - q[1];
    if (Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9) return true;
    angles.push(Math.atan2(dy, dx));
  }
  angles.sort((a, b) => a - b);
  let gap = angles[0] + 2 * Math.PI - angles[angles.length - 1];
  for (let i = 1; i < angles.length; i++) gap = Math.max(gap, angles[i] - angles[i - 1]);
  return gap <= Math.PI + 1e-9;
}

function rng(seed: number) {
  let s = seed;
  return () => ((s = (s * 48271) % 2147483647) / 2147483647);
}

const edgeMids = (x: number, y: number): P[] => [[x - 0.5, y], [x + 0.5, y], [x, y - 0.5], [x, y + 0.5]];

describe("convexHull 2D", () => {
  it("乱数の塗りで、別の方法の判定と一致する（150 例）", () => {
    const random = rng(7);
    for (let t = 0; t < 150; t++) {
      const cols = 3 + Math.floor(random() * 8), rows = 3 + Math.floor(random() * 8);
      const on: Array<[number, number, number]> = [];
      const density = 0.03 + random() * 0.3;
      for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) if (random() < density) on.push([x, y, 0]);
      const got = convexHull(input(cols, rows, 1, on), "2d", false);
      const pts = on.flatMap(([x, y]) => edgeMids(x, y));
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
          expect([t, x, y, got[y * cols + x]]).toEqual([t, x, y, pts.length && inHull([x, y], pts) ? 1 : 0]);
        }
      }
    }
  });

  it("離れた 2 つの正方形: 全体では間が埋まり、塊ごとでは変わらない", () => {
    const src = input(20, 10, 1, [...square(1, 2, 3), ...square(12, 2, 3)]);
    const whole = convexHull(src, "2d", false);
    expect(whole[3 * 20 + 8]).toBe(1);
    expect(sum(whole)).toBeGreaterThan(18);
    expect(convexHull(src, "2d", true)).toEqual(src.fg);
  });

  it("1 画素幅の斜めの線と 1 画素は太らない", () => {
    const line = input(12, 12, 1, Array.from({ length: 10 }, (_, i): [number, number, number] => [i + 1, i + 1, 0]));
    expect(convexHull(line, "2d", false)).toEqual(line.fg);
    const dot = input(5, 5, 1, [[2, 2, 0]]);
    expect(convexHull(dot, "2d", false)).toEqual(dot.fg);
    expect(convexHull(input(5, 5, 1, []), "2d", false)).toEqual(new Uint8Array(25));
  });

  it("スライスごとに独立で、入力は変えない", () => {
    const src = input(10, 10, 2, [...square(1, 1, 2, 0), ...square(6, 6, 2, 1)], [0, 1]);
    const before = src.fg.slice();
    expect(convexHull(src, "2d", false)).toEqual(before);
    expect(src.fg).toEqual(before);
  });
});

describe("convexHull 3D", () => {
  /** 別の方法: スライス面の断面 = 面をはさむ 2 点の組を補間した点の 2D 凸包。 */
  function brute(on: Array<[number, number, number]>, z: number[], cols: number, rows: number): Uint8Array {
    const order = z.map((_, i) => i).sort((a, b) => z[a] - z[b]);
    const zz = order.map((i) => z[i]);
    const pts: Array<[number, number, number]> = [];
    for (const [x, y, k] of on) {
      const s = order.indexOf(k), n = zz.length;
      const lo = s > 0 ? (zz[s] + zz[s - 1]) / 2 : zz[0] - (zz[1] - zz[0]) / 2;
      const hi = s < n - 1 ? (zz[s] + zz[s + 1]) / 2 : zz[s] + (zz[s] - zz[s - 1]) / 2;
      for (const [mx, my] of edgeMids(x, y)) pts.push([mx, my, zz[s]]);
      pts.push([x, y, lo], [x, y, hi]);
    }
    const out = new Uint8Array(cols * rows * z.length);
    for (let k = 0; k < z.length; k++) {
      const h = z[k];
      const cut: P[] = [];
      for (const a of pts) {
        if (a[2] === h) cut.push([a[0], a[1]]);
        if (a[2] >= h) continue;
        for (const b of pts) {
          if (b[2] <= h) continue;
          const t = (h - a[2]) / (b[2] - a[2]);
          cut.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
        }
      }
      if (!cut.length) continue;
      for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) if (inHull([x, y], cut)) out[(k * rows + y) * cols + x] = 1;
    }
    return out;
  }

  it("乱数の塗りで、別の方法の断面と一致する（不等間隔・順不同の位置を含む 120 例）", () => {
    const random = rng(23);
    for (let t = 0; t < 120; t++) {
      const cols = 3 + Math.floor(random() * 5), rows = 3 + Math.floor(random() * 5), depth = 2 + Math.floor(random() * 4);
      const z: number[] = [];
      let at = -40;
      for (let k = 0; k < depth; k++) z.push((at += t % 2 ? 2.5 : 1 + Math.floor(random() * 5)));
      if (t % 3 === 0) z.reverse();
      const on: Array<[number, number, number]> = [];
      const density = 0.02 + random() * 0.15;
      for (let k = 0; k < depth; k++) for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) if (random() < density) on.push([x, y, k]);
      if (!on.length) on.push([1, 1, 0]);
      const got = convexHull(input(cols, rows, depth, on, z), "3d", false);
      expect([t, Array.from(got)]).toEqual([t, Array.from(brute(on, z, cols, rows))]);
    }
  });

  it("別のスライスの 2 つの正方形: 間のスライスに途中の位置の正方形ができる", () => {
    const src = input(16, 8, 5, [...square(0, 2, 3, 0), ...square(8, 2, 3, 4)], [0, 2, 4, 6, 8]);
    const out = convexHull(src, "3d", false);
    const mid = out.subarray(2 * 16 * 8, 3 * 16 * 8);
    expect(mid[3 * 16 + 5]).toBe(1);
    expect(mid[3 * 16 + 0]).toBe(0);
    expect(mid[3 * 16 + 10]).toBe(0);
    expect(convexHull(src, "3d", true)).toEqual(src.fg);
    expect(convexHull(src, "2d", false)).toEqual(src.fg);
  });

  it("1 ボクセルは変わらない。位置が無ければ失敗する", () => {
    const one = input(5, 5, 3, [[2, 2, 1]], [0, 3, 4]);
    expect(convexHull(one, "3d", false)).toEqual(one.fg);
    expect(() => convexHull(input(5, 5, 3, [[2, 2, 1]]), "3d", false)).toThrow();
  });
});
