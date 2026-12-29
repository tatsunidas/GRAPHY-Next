/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 塗りの島（つながった塊）の番号付けと、大きさによる選び出し（純関数）。
 * 3D は奥行きの順（位置の順）で隣のスライスをつなぐ。2D はスライスごと。
 */

export type Connectivity = 6 | 18 | 26;

export interface IslandInput {
  /** 前景（非 0）。z-major の cols×rows×depth。 */
  fg: Uint8Array;
  cols: number;
  rows: number;
  depth: number;
  /** 奥行きの順に並べたスライス番号。省略は番号順。 */
  order?: ReadonlyArray<number>;
}

export interface Islands {
  /** 画素ごとの島の番号（背景は 0）。 */
  labels: Int32Array;
  /** 島の番号 − 1 → 大きさ。 */
  sizes: number[];
  /** 島の番号 − 1 → 画素の数。 */
  voxels: number[];
}

/** 隣とみなす相対位置。6/18/26 は、ずれる軸の数が 1/2/3 以下。2D は面内だけ（6 は 4 近傍）。 */
export function neighborOffsets(conn: Connectivity, dim: "2d" | "3d"): Array<[number, number, number]> {
  const max = conn === 6 ? 1 : conn === 18 ? 2 : 3;
  const out: Array<[number, number, number]> = [];
  for (let z = -1; z <= 1; z++)
    for (let y = -1; y <= 1; y++)
      for (let x = -1; x <= 1; x++) {
        const n = Math.abs(x) + Math.abs(y) + Math.abs(z);
        if (n === 0 || n > max || (dim === "2d" && z !== 0)) continue;
        out.push([x, y, z]);
      }
  return out;
}

/**
 * 島に番号を付ける。`sizeOfVoxel` はそのスライスの 1 画素の大きさ（3D は体積、2D は面積）。
 */
export function labelIslands(src: IslandInput, dim: "2d" | "3d", conn: Connectivity, sizeOfVoxel: (slice: number) => number = () => 1): Islands {
  const { fg, cols, rows, depth } = src;
  const len = cols * rows;
  const order = src.order ?? Array.from({ length: depth }, (_, i) => i);
  // 奥行きの順の番号 k ↔ スライス番号。走査は k の格子で行う。
  const rank = new Int32Array(depth);
  order.forEach((slice, k) => (rank[slice] = k));
  const offsets = neighborOffsets(conn, dim);
  const labels = new Int32Array(fg.length);
  let count = 0;
  for (let i = 0; i < fg.length; i++) if (fg[i]) count++;
  const stack = new Int32Array(count);
  const sizes: number[] = [];
  const voxels: number[] = [];
  for (let start = 0; start < fg.length; start++) {
    if (!fg[start] || labels[start]) continue;
    const id = sizes.length + 1;
    let top = 0;
    let n = 0;
    let size = 0;
    labels[start] = id;
    stack[top++] = start;
    while (top > 0) {
      const p = stack[--top];
      const s = Math.floor(p / len);
      const y = Math.floor((p - s * len) / cols);
      const x = p - s * len - y * cols;
      n++;
      size += sizeOfVoxel(s);
      for (const [dx, dy, dz] of offsets) {
        const nx = x + dx, ny = y + dy, k = rank[s] + dz;
        if (nx < 0 || ny < 0 || nx >= cols || ny >= rows || k < 0 || k >= depth) continue;
        const q = order[k] * len + ny * cols + nx;
        if (!fg[q] || labels[q]) continue;
        labels[q] = id;
        stack[top++] = q;
      }
    }
    sizes.push(size);
    voxels.push(n);
  }
  return { labels, sizes, voxels };
}

export type IslandRule = { kind: "min"; min: number } | { kind: "largest" };

export interface IslandChoice {
  /** 島の番号 − 1 → 残すか。 */
  keep: boolean[];
  kept: number;
  removed: number;
  keptVoxels: number;
  removedVoxels: number;
}

/** 丸めの誤差で「ちょうど」が消えないようにする余裕。 */
const REL = 1e-9;

export function chooseIslands(islands: Pick<Islands, "sizes" | "voxels">, rule: IslandRule): IslandChoice {
  const { sizes, voxels } = islands;
  let min = 0;
  if (rule.kind === "min") min = rule.min;
  else for (const v of sizes) if (v > min) min = v;
  const keep = sizes.map((v) => v >= min * (1 - REL));
  const out: IslandChoice = { keep, kept: 0, removed: 0, keptVoxels: 0, removedVoxels: 0 };
  keep.forEach((k, i) => {
    if (k) {
      out.kept++;
      out.keptVoxels += voxels[i];
    } else {
      out.removed++;
      out.removedVoxels += voxels[i];
    }
  });
  return out;
}

export function keptForeground(labels: Int32Array, keep: ReadonlyArray<boolean>): Uint8Array {
  const out = new Uint8Array(labels.length);
  for (let i = 0; i < labels.length; i++) if (labels[i] && keep[labels[i] - 1]) out[i] = 1;
  return out;
}
