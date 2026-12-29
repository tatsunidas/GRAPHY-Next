/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 塗りをなめらかにする（中央値・ガウス）。純関数。
 *
 * <p>番号の地図（0 は背景）を入れ、各画素で「周りのうちどの番号が優勢か」を返す。塗り 1 件なら 0/1 の地図。
 * 複数の塗りをまとめて入れると、境目にすき間を作らない（どの画素も、点数が最大の 1 つになる）。
 * 画像の外は背景。
 */

export type SmoothMethod = "median" | "gaussian";

export interface SmoothInput {
  /** 番号の地図。z-major の cols×rows×depth。 */
  labels: Uint8Array;
  cols: number;
  rows: number;
  depth: number;
  colSpacing: number;
  rowSpacing: number;
  /** 3D のときのスライスの間隔（等間隔とみなせる値）。無ければ 2D。 */
  sliceSpacing?: number;
  /** 奥行きの順に並べたスライス番号。省略は番号順。 */
  order?: ReadonlyArray<number>;
}

interface Kernel {
  offsets: Array<[number, number, number]>;
  weights: number[];
}

/** 中央値は半径 `size` の楕円体を同じ重みで、ガウスは標準偏差 `size`（3σ まで）。 */
export function smoothingKernel(method: SmoothMethod, size: number, spacing: { col: number; row: number; slice?: number }): Kernel {
  const reach = method === "median" ? size : 3 * size;
  const rx = Math.floor(reach / spacing.col + 1e-9);
  const ry = Math.floor(reach / spacing.row + 1e-9);
  const rz = spacing.slice ? Math.floor(reach / spacing.slice + 1e-9) : 0;
  const out: Kernel = { offsets: [], weights: [] };
  for (let z = -rz; z <= rz; z++)
    for (let y = -ry; y <= ry; y++)
      for (let x = -rx; x <= rx; x++) {
        const d2 = (x * spacing.col) ** 2 + (y * spacing.row) ** 2 + (z * (spacing.slice ?? 0)) ** 2;
        if (d2 > reach * reach * (1 + 1e-9)) continue;
        out.offsets.push([x, y, z]);
        out.weights.push(method === "median" ? 1 : Math.exp(-d2 / (2 * size * size)));
      }
  return out;
}

export function smoothLabels(src: SmoothInput, method: SmoothMethod, size: number): Uint8Array {
  const { labels, cols, rows, depth } = src;
  const len = cols * rows;
  const order = src.order ?? Array.from({ length: depth }, (_, i) => i);
  const { offsets, weights } = smoothingKernel(method, size, { col: src.colSpacing, row: src.rowSpacing, slice: src.sliceSpacing });
  const total = weights.reduce((a, b) => a + b, 0);
  const rank = new Int32Array(depth);
  order.forEach((slice, k) => (rank[slice] = k));
  // 前景を含む箱を、届く距離だけ広げた所だけを計算する（外は背景のまま）。
  const lo = [cols, rows, depth], hi = [-1, -1, -1];
  for (let i = 0; i < labels.length; i++) {
    if (!labels[i]) continue;
    const s = Math.floor(i / len);
    const p = [i % cols, Math.floor((i - s * len) / cols), rank[s]];
    for (let a = 0; a < 3; a++) {
      lo[a] = Math.min(lo[a], p[a]);
      hi[a] = Math.max(hi[a], p[a]);
    }
  }
  const out = new Uint8Array(labels.length);
  if (hi[0] < 0) return out;
  const reach = [0, 1, 2].map((a) => offsets.reduce((m, o) => Math.max(m, Math.abs(o[a])), 0));
  const dims = [cols, rows, depth];
  const from = lo.map((v, a) => Math.max(0, v - reach[a]));
  const to = hi.map((v, a) => Math.min(dims[a] - 1, v + reach[a]));
  const score = new Float64Array(256);
  const seen: number[] = [];
  for (let k = from[2]; k <= to[2]; k++)
    for (let y = from[1]; y <= to[1]; y++)
      for (let x = from[0]; x <= to[0]; x++) {
        let foreground = 0;
        for (let n = 0; n < offsets.length; n++) {
          const [dx, dy, dz] = offsets[n];
          const xx = x + dx, yy = y + dy, kk = k + dz;
          if (xx < 0 || yy < 0 || kk < 0 || xx >= cols || yy >= rows || kk >= depth) continue;
          const v = labels[order[kk] * len + yy * cols + xx];
          if (!v) continue;
          if (score[v] === 0) seen.push(v);
          score[v] += weights[n];
          foreground += weights[n];
        }
        // 背景の点数は残り（画像の外を含む）。同点は、今の番号、次に背景を取る。
        const here = order[k] * len + y * cols + x;
        let best = 0;
        let bestScore = total - foreground;
        for (const v of seen) {
          if (score[v] > bestScore * (1 + 1e-12) || (v === labels[here] && score[v] >= bestScore * (1 - 1e-12))) {
            best = v;
            bestScore = score[v];
          }
        }
        out[here] = best;
        for (const v of seen) score[v] = 0;
        seen.length = 0;
      }
  return out;
}
