/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 塗りの前景（z-major の 0/1）の演算（純関数）。 */

export interface Grid {
  cols: number;
  rows: number;
  depth: number;
}

/** A − B。順のある 2 項演算。 */
export function subtractMasks(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length);
  for (let i = 0; i < a.length; i++) out[i] = a[i] && !b[i] ? 1 : 0;
  return out;
}

/** 格子の全体を範囲にした反転。 */
export function invertMask(a: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length);
  for (let i = 0; i < a.length; i++) out[i] = a[i] ? 0 : 1;
  return out;
}

export interface Offset {
  /** 右（列の増える向き）・下（行の増える向き）・次のスライス、の画素数。 */
  dx: number;
  dy: number;
  dz: number;
}

/** 格子の中で平行移動する。外へ出た分は消える（`lost` はその数）。 */
export function shiftMask(a: Uint8Array, g: Grid, o: Offset): { out: Uint8Array; lost: number } {
  const out = new Uint8Array(a.length);
  let lost = 0;
  const len = g.cols * g.rows;
  for (let i = 0; i < a.length; i++) {
    if (!a[i]) continue;
    const z = Math.floor(i / len) + o.dz;
    const y = Math.floor((i % len) / g.cols) + o.dy;
    const x = (i % g.cols) + o.dx;
    if (x < 0 || y < 0 || z < 0 || x >= g.cols || y >= g.rows || z >= g.depth) lost++;
    else out[z * len + y * g.cols + x] = 1;
  }
  return { out, lost };
}

/** mm の移動量を画素数にする（四捨五入）。間隔が分からない向き（0 以下）は、入れた数を画素数とみなす。 */
export function offsetInVoxels(
  mm: { right: number; down: number; next: number },
  spacing: { col: number; row: number; slice: number },
): Offset {
  const to = (v: number, s: number) => Math.round(s > 0 ? v / s : v) || 0;
  return { dx: to(mm.right, spacing.col), dy: to(mm.down, spacing.row), dz: to(mm.next, spacing.slice) };
}
