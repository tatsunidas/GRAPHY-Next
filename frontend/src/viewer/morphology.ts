/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 塗り（2 値）の整形: 膨張・収縮・開・閉・穴埋め。純関数（`fw/roi-manager-design.md`）。
 *
 * <ul>
 *   <li>膨張・収縮は構造要素の画素数ではなく**距離（mm）**で決める。画素間隔と奥行きが違っても、
 *       どの向きにも同じ長さだけ広がる。距離は厳密な二乗距離変換（Felzenszwalb &amp; Huttenlocher）を
 *       軸ごとの実際の位置で行う（不等間隔の奥行きもそのまま扱える）。</li>
 *   <li>画像の外は背景。そのため半径より広い余白を足した作業域で計算する（閉の結果が元を必ず含む）。</li>
 * </ul>
 */
import type { SliceGeometry } from "./sliceGeometry";
import { convexHull } from "./convexHull";

export type MorphOp = "dilate" | "erode" | "open" | "close" | "fill" | "hull";
export type MorphDim = "2d" | "3d";

export interface MorphInput {
  /** 前景（非 0）。z-major の cols×rows×depth。 */
  fg: Uint8Array;
  cols: number;
  rows: number;
  depth: number;
  /** 列方向・行方向の画素間隔。未校正なら 1（半径は画素の数）。 */
  colSpacing: number;
  rowSpacing: number;
  /** 3D のときの各スライス（添字順）の法線方向の位置。順不同でよい。 */
  zPositions?: ReadonlyArray<number>;
}

/** 3D の整形ができない理由。できるなら null。 */
export type Morph3dProblem = "single" | "noPosition" | "orientation" | "shear" | "duplicates";

/** 面内のずれを無視できるガントリ傾斜の上限（度）。これを超えると奥行き方向の距離が真っすぐでなくなる。 */
const MAX_SHEAR_DEG = 0.5;

export function morph3dProblem(g: SliceGeometry, depth: number): Morph3dProblem | null {
  if (depth < 2) return "single";
  if (g.source !== "ipp") return "noPosition";
  if (!g.iopConsistent) return "orientation";
  if (g.shearDeg > MAX_SHEAR_DEG) return "shear";
  if (g.kind === "duplicates") return "duplicates";
  return null;
}

const INF = 1e20;

/** 位置 p（昇順）の上の 1 次元の二乗距離変換。d[q] = min_i (p[q]-p[i])² + f[i]。 */
function edt1d(f: Float64Array, p: Float64Array, n: number, d: Float64Array, v: Int32Array, z: Float64Array): void {
  const cross = (q: number, i: number) => (f[q] + p[q] * p[q] - (f[i] + p[i] * p[i])) / (2 * (p[q] - p[i]));
  let k = 0;
  v[0] = 0;
  z[0] = -INF;
  z[1] = INF;
  for (let q = 1; q < n; q++) {
    let s = cross(q, v[k]);
    while (k > 0 && s <= z[k]) {
      k--;
      s = cross(q, v[k]);
    }
    if (s <= z[k]) {
      v[0] = q;
      continue;
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = INF;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < p[q]) k++;
    const i = v[k];
    d[q] = (p[q] - p[i]) * (p[q] - p[i]) + f[i];
  }
}

/** 余白つきの作業域。px/py/pz は各軸の格子点の位置。 */
export interface Grid {
  data: Uint8Array;
  nx: number;
  ny: number;
  nz: number;
  px: Float64Array;
  py: Float64Array;
  pz: Float64Array;
}

/** `seed` の値を持つ点までの二乗距離。 */
export function squaredDistance(g: Grid, seed: 0 | 1): Float64Array {
  const { nx, ny, nz } = g;
  const out = new Float64Array(g.data.length);
  for (let i = 0; i < out.length; i++) out[i] = g.data[i] === seed ? 0 : INF;
  const n = Math.max(nx, ny, nz);
  const f = new Float64Array(n);
  const d = new Float64Array(n);
  const v = new Int32Array(n);
  const z = new Float64Array(n + 1);
  const pass = (start: number, stride: number, len: number, p: Float64Array) => {
    for (let i = 0; i < len; i++) f[i] = out[start + i * stride];
    edt1d(f, p, len, d, v, z);
    for (let i = 0; i < len; i++) out[start + i * stride] = d[i];
  };
  for (let k = 0; k < nz; k++) {
    for (let y = 0; y < ny; y++) pass((k * ny + y) * nx, 1, nx, g.px);
    for (let x = 0; x < nx; x++) pass(k * ny * nx + x, nx, ny, g.py);
  }
  if (nz > 1) for (let i = 0; i < nx * ny; i++) pass(i, nx * ny, nz, g.pz);
  return out;
}

const limit = (r: number) => r * r + 1e-9 * Math.max(1, r * r);

function dilate(g: Grid, r: number): Grid {
  const d = squaredDistance(g, 1);
  const data = new Uint8Array(g.data.length);
  const t = limit(r);
  for (let i = 0; i < data.length; i++) data[i] = d[i] <= t ? 1 : 0;
  return { ...g, data };
}

function erode(g: Grid, r: number): Grid {
  const d = squaredDistance(g, 0);
  const data = new Uint8Array(g.data.length);
  const t = limit(r);
  for (let i = 0; i < data.length; i++) data[i] = d[i] > t ? 1 : 0;
  return { ...g, data };
}

/** 外周とつながらない背景を前景にする（面でつながる向きだけ。nz=1 は面内の 4 近傍）。 */
function fill(g: Grid): Grid {
  const { nx, ny, nz, data } = g;
  const outside = new Uint8Array(data.length);
  const stack: number[] = [];
  const push = (i: number) => {
    if (!data[i] && !outside[i]) {
      outside[i] = 1;
      stack.push(i);
    }
  };
  for (let k = 0; k < nz; k++) {
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        const edge = x === 0 || y === 0 || x === nx - 1 || y === ny - 1 || (nz > 1 && (k === 0 || k === nz - 1));
        if (edge) push((k * ny + y) * nx + x);
      }
    }
  }
  const slice = nx * ny;
  while (stack.length) {
    const i = stack.pop() as number;
    const k = (i / slice) | 0;
    const y = ((i - k * slice) / nx) | 0;
    const x = i - k * slice - y * nx;
    if (x > 0) push(i - 1);
    if (x < nx - 1) push(i + 1);
    if (y > 0) push(i - nx);
    if (y < ny - 1) push(i + nx);
    if (k > 0) push(i - slice);
    if (k < nz - 1) push(i + slice);
  }
  const out = new Uint8Array(data.length);
  for (let i = 0; i < out.length; i++) out[i] = outside[i] ? 0 : 1;
  return { ...g, data: out };
}

function apply(g: Grid, op: MorphOp, r: number): Grid {
  switch (op) {
    case "dilate": return dilate(g, r);
    case "erode": return erode(g, r);
    case "open": return dilate(erode(g, r), r);
    case "close": return erode(dilate(g, r), r);
    case "fill": return fill(g);
    case "hull": throw new Error("hull is handled by convexHull");
  }
}

/**
 * 軸の格子点: 実在の点 [lo, hi] の前後に、r より遠くまで届く余白の点を足す。
 * `real[i]` は元の添字（余白と画像の外は -1）。
 */
function axis(pos: ReadonlyArray<number>, lo: number, hi: number, r: number): { p: Float64Array; real: Int32Array } {
  const n = pos.length;
  const first = n > 1 ? pos[1] - pos[0] : 1;
  const last = n > 1 ? pos[n - 1] - pos[n - 2] : 1;
  const at = (i: number) => (i < 0 ? pos[0] + i * first : i >= n ? pos[n - 1] + (i - n + 1) * last : pos[i]);
  // 余白の端は膨張が届かない点でなければならない。丸め誤差で「ちょうど r」を取りこぼさないよう、余裕を持って比べる。
  const reach = Math.sqrt(limit(r)) + 1e-6;
  let a = lo - 1;
  while (at(lo) - at(a) <= reach) a--;
  let b = hi + 1;
  while (at(b) - at(hi) <= reach) b++;
  const p = new Float64Array(b - a + 1);
  const real = new Int32Array(b - a + 1);
  for (let i = a; i <= b; i++) {
    p[i - a] = at(i);
    real[i - a] = i >= 0 && i < n ? i : -1;
  }
  return { p, real };
}

const evenly = (n: number, spacing: number) => Array.from({ length: n }, (_, i) => i * spacing);

/** 前景の外接箱（添字）。無ければ null。 */
function bounds(src: MorphInput, order: ReadonlyArray<number>, from: number, to: number) {
  const { fg, cols, rows } = src;
  let x0 = cols, x1 = -1, y0 = rows, y1 = -1, k0 = -1, k1 = -1;
  for (let k = from; k <= to; k++) {
    const base = order[k] * cols * rows;
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        if (!fg[base + y * cols + x]) continue;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
        if (k0 < 0) k0 = k;
        k1 = k;
      }
    }
  }
  return x1 < 0 ? null : { x0, x1, y0, y1, k0, k1 };
}

/** 並び順 `order` の [from, to] を 1 つの体として整形し、`out` に書く。 */
function runBlock(
  src: MorphInput, op: MorphOp, r: number, out: Uint8Array,
  order: ReadonlyArray<number>, from: number, to: number, zPos: ReadonlyArray<number> | null,
): void {
  const b = bounds(src, order, from, to);
  if (!b) return;
  const { cols, rows } = src;
  const pad = op === "fill" ? 0 : r;
  const ax = axis(evenly(cols, src.colSpacing), b.x0, b.x1, pad);
  const ay = axis(evenly(rows, src.rowSpacing), b.y0, b.y1, pad);
  const az = zPos ? axis(zPos, b.k0, b.k1, pad) : { p: new Float64Array(1), real: Int32Array.of(b.k0) };
  const nx = ax.p.length, ny = ay.p.length, nz = az.p.length;
  const data = new Uint8Array(nx * ny * nz);
  const sliceOf = (k: number) => (az.real[k] < 0 ? -1 : order[az.real[k]] * cols * rows);
  for (let k = 0; k < nz; k++) {
    const base = sliceOf(k);
    if (base < 0) continue;
    for (let y = 0; y < ny; y++) {
      if (ay.real[y] < 0) continue;
      for (let x = 0; x < nx; x++) {
        if (ax.real[x] >= 0 && src.fg[base + ay.real[y] * cols + ax.real[x]]) data[(k * ny + y) * nx + x] = 1;
      }
    }
  }
  const res = apply({ data, nx, ny, nz, px: ax.p, py: ay.p, pz: az.p }, op, r);
  for (let k = 0; k < nz; k++) {
    const base = sliceOf(k);
    if (base < 0) continue;
    for (let y = 0; y < ny; y++) {
      if (ay.real[y] < 0) continue;
      for (let x = 0; x < nx; x++) {
        if (ax.real[x] >= 0 && res.data[(k * ny + y) * nx + x]) out[base + ay.real[y] * cols + ax.real[x]] = 1;
      }
    }
  }
}

/**
 * 整形した前景（0/1）を返す。入力は変えない。`radius` は間隔と同じ単位（穴埋め・凸包では使わない）。
 * `perObject` は凸包だけで使う（つながった塊ごとに囲む）。
 */
export function morphology(src: MorphInput, op: MorphOp, dim: MorphDim, radius: number, perObject = false): Uint8Array {
  if (op === "hull") return convexHull(src, dim, perObject);
  const out = new Uint8Array(src.fg.length);
  const index = Array.from({ length: src.depth }, (_, i) => i);
  if (dim === "2d") {
    for (let k = 0; k < src.depth; k++) runBlock(src, op, radius, out, index, k, k, null);
    return out;
  }
  const z = src.zPositions;
  if (!z || z.length !== src.depth) throw new Error("3D morphology needs a position for every slice");
  const order = index.sort((a, b) => z[a] - z[b]);
  runBlock(src, op, radius, out, order, 0, src.depth - 1, order.map((i) => z[i]));
  return out;
}
