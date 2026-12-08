/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * ROI のスライス間補間（形状補間）。純関数。Cornerstone に依存しない。
 *
 * <p>方式は Raya & Udupa（1990, IEEE Trans Med Imaging 9(1):32–42）の形状補間: 2 枚の 2 値の断面を符号付き距離（内が正）の
 * 画像にして線形補間し、非負の領域を間のスライスの断面とする。距離を補間するので、濃度の補間のように元のスライスに沿った
 * 鋭いエッジの人工物が出ない。ゼロ等値線は marching squares でサブ画素の輪郭にする。
 *
 * <p>座標は ROI の画素座標と同じ（**左上隅が 0**。画素 (i,j) の中心は (i+0.5, j+0.5)）。
 *
 * <p>既知の限界: 2 つの形が重ならないと間で縮んで消える（空を返す）。補間は形の推定であって測定ではない。
 */
import type { PointPx } from "./roiRead";

/** 1 本の閉じた輪郭と、その向き。 */
export interface InterpolatedShape {
  /** 外側の輪郭（面積の大きい順）。頂点は間引き済み。 */
  contours: PointPx[][];
  /** 内側の輪郭（穴）の数。閉ポリゴン ROI は穴を持てないので作らず、件数だけ返す。 */
  holes: number;
}

/** 頂点数の上限（フリーハンド ROI と同じ）。 */
export const MAX_CONTOUR_VERTICES = 256;
/** 輪郭を間引く許容（画素）。 */
export const SIMPLIFY_TOLERANCE_PX = 0.5;
/** SDF の作業域の余白（画素）。ゼロ等値線は 2 枚の和の中に収まるので、外側が負になる 2 画素あれば閉じた輪郭になる。 */
const PAD = 2;

// ── 距離変換 ────────────────────────────────────────────────────────

const INF = 1e20;

/** 1 次元の厳密な二乗距離変換（Felzenszwalb & Huttenlocher）。f は入力、d は出力。v・z は作業用。 */
function edt1d(f: Float64Array, n: number, d: Float64Array, v: Int32Array, z: Float64Array): void {
  const cross = (q: number, p: number) => (f[q] + q * q - (f[p] + p * p)) / (2 * q - 2 * p);
  let k = 0;
  v[0] = 0;
  z[0] = -INF;
  z[1] = INF;
  for (let q = 1; q < n; q++) {
    let s = cross(q, v[k]);
    while (s <= z[k]) {
      k--;
      s = cross(q, v[k]);
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = INF;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    const p = v[k];
    d[q] = (q - p) * (q - p) + f[p];
  }
}

/** 値が真の画素（seed）から各画素までの二乗距離（画素単位）。seed が 1 つも無ければ全部 INF。 */
function squaredDistanceTo(seed: Uint8Array, w: number, h: number): Float64Array {
  const out = new Float64Array(w * h);
  const n = Math.max(w, h);
  const f = new Float64Array(n);
  const d = new Float64Array(n);
  const v = new Int32Array(n);
  const z = new Float64Array(n + 1);
  for (let i = 0; i < w * h; i++) out[i] = seed[i] ? 0 : INF;
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) f[y] = out[y * w + x];
    edt1d(f, h, d, v, z);
    for (let y = 0; y < h; y++) out[y * w + x] = d[y];
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) f[x] = out[y * w + x];
    edt1d(f, w, d, v, z);
    for (let x = 0; x < w; x++) out[y * w + x] = d[x];
  }
  return out;
}

/**
 * 符号付き距離（内が正、境界は画素の中心どうしの中間＝±0.5）。
 * 内の画素は最も近い外の画素までの距離 − 0.5、外の画素は −(最も近い内の画素までの距離 − 0.5)。
 */
export function signedDistance(mask: Uint8Array, w: number, h: number): Float64Array {
  const inside = new Uint8Array(w * h);
  const outside = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    if (mask[i]) inside[i] = 1;
    else outside[i] = 1;
  }
  const toIn = squaredDistanceTo(inside, w, h);
  const toOut = squaredDistanceTo(outside, w, h);
  const sd = new Float64Array(w * h);
  for (let i = 0; i < w * h; i++) {
    sd[i] = mask[i] ? Math.sqrt(toOut[i]) - 0.5 : -(Math.sqrt(toIn[i]) - 0.5);
  }
  return sd;
}

// ── marching squares ────────────────────────────────────────────────

type Edge = 0 | 1 | 2 | 3; // 0=T, 1=R, 2=B, 3=L
const T = 0, R = 1, B = 2, L = 3;

/** ケース（TL=1, TR=2, BR=4, BL=8 が内）→ 向き付きの辺の組。内が進行方向の左（画面で見て）。5・10 は鞍点で別扱い。 */
const SEGMENTS: Record<number, Array<[Edge, Edge]>> = {
  1: [[L, T]], 14: [[T, L]],
  2: [[T, R]], 13: [[R, T]],
  3: [[L, R]], 12: [[R, L]],
  4: [[R, B]], 11: [[B, R]],
  6: [[T, B]], 9: [[B, T]],
  7: [[L, B]], 8: [[B, L]],
};

/**
 * 格子 f（w×h。節点 (i,j) の位置は (ox+i+0.5, oy+j+0.5)）の f=0 の等値線を、閉じた輪郭の列で返す。
 * f ≥ 0 を内とする。外周の節点がすべて負であることが前提（余白で保証する）。
 */
export function isoContours(f: Float64Array, w: number, h: number, ox: number, oy: number): PointPx[][] {
  const inside = (i: number, j: number) => f[j * w + i] >= 0;
  // 辺の識別子: 水平辺（節点 (i,j)-(i+1,j)）= 2*(j*w+i)、垂直辺（節点 (i,j)-(i,j+1)）= 2*(j*w+i)+1
  const edgeId = (i: number, j: number, e: Edge): number => {
    if (e === T) return 2 * (j * w + i);
    if (e === B) return 2 * ((j + 1) * w + i);
    if (e === L) return 2 * (j * w + i) + 1;
    return 2 * (j * w + i + 1) + 1;
  };
  const next = new Map<number, number>();
  for (let j = 0; j < h - 1; j++) {
    for (let i = 0; i < w - 1; i++) {
      const tl = inside(i, j), tr = inside(i + 1, j), br = inside(i + 1, j + 1), bl = inside(i, j + 1);
      const c = (tl ? 1 : 0) | (tr ? 2 : 0) | (br ? 4 : 0) | (bl ? 8 : 0);
      if (c === 0 || c === 15) continue;
      let segs: Array<[Edge, Edge]>;
      if (c === 5 || c === 10) {
        const centre = (f[j * w + i] + f[j * w + i + 1] + f[(j + 1) * w + i + 1] + f[(j + 1) * w + i]) / 4 >= 0;
        if (c === 5) segs = centre ? [[R, T], [L, B]] : [[L, T], [R, B]];
        else segs = centre ? [[T, L], [B, R]] : [[T, R], [B, L]];
      } else {
        segs = SEGMENTS[c];
      }
      for (const [a, b] of segs) next.set(edgeId(i, j, a), edgeId(i, j, b));
    }
  }
  // 辺の識別子 → 位置（辺の両端の f の線形補間）
  const pos = (id: number): PointPx => {
    const vertical = id % 2 === 1;
    const node = (id - (vertical ? 1 : 0)) / 2;
    const i = node % w, j = (node - i) / w;
    const a = f[node];
    const b = vertical ? f[node + w] : f[node + 1];
    const t = a / (a - b); // 符号が違う辺だけが来る（a ≠ b）
    return vertical ? [ox + i + 0.5, oy + j + 0.5 + t] : [ox + i + 0.5 + t, oy + j + 0.5];
  };
  const loops: PointPx[][] = [];
  const seen = new Set<number>();
  for (const start of next.keys()) {
    if (seen.has(start)) continue;
    const loop: PointPx[] = [];
    let cur = start;
    while (!seen.has(cur)) {
      seen.add(cur);
      loop.push(pos(cur));
      const n = next.get(cur);
      if (n === undefined) break;
      cur = n;
    }
    if (loop.length >= 3) loops.push(loop);
  }
  return loops;
}

/** shoelace の符号付き面積（画面座標）。このファイルの向き（内が左）では、外側の輪郭が負、穴が正。 */
export function signedArea(loop: ReadonlyArray<PointPx>): number {
  let a = 0;
  for (let i = 0; i < loop.length; i++) {
    const p = loop[i], q = loop[(i + 1) % loop.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

// ── 間引き ──────────────────────────────────────────────────────────

function distToSegment(p: PointPx, a: PointPx, b: PointPx): number {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

function dp(pts: ReadonlyArray<PointPx>, lo: number, hi: number, tol: number, keep: boolean[]): void {
  let worst = -1, at = -1;
  for (let i = lo + 1; i < hi; i++) {
    const d = distToSegment(pts[i], pts[lo], pts[hi]);
    if (d > worst) { worst = d; at = i; }
  }
  if (worst > tol && at > 0) {
    keep[at] = true;
    dp(pts, lo, at, tol, keep);
    dp(pts, at, hi, tol, keep);
  }
}

/** 閉じた輪郭の Douglas-Peucker。始点から最も遠い点で 2 つに割って、それぞれを開いた線として間引く。 */
export function simplifyClosed(loop: ReadonlyArray<PointPx>, tol: number): PointPx[] {
  if (loop.length <= 4) return loop.map((p) => [p[0], p[1]] as PointPx);
  let far = 0, fd = -1;
  for (let i = 1; i < loop.length; i++) {
    const d = Math.hypot(loop[i][0] - loop[0][0], loop[i][1] - loop[0][1]);
    if (d > fd) { fd = d; far = i; }
  }
  const keep = new Array<boolean>(loop.length).fill(false);
  keep[0] = true;
  keep[far] = true;
  dp(loop, 0, far, tol, keep);
  const second = [...loop.slice(far), loop[0]];
  const keep2 = new Array<boolean>(second.length).fill(false);
  dp(second, 0, second.length - 1, tol, keep2);
  const out: PointPx[] = [];
  for (let i = 0; i < loop.length; i++) if (keep[i]) out.push([loop[i][0], loop[i][1]]);
  for (let i = 1; i < second.length - 1; i++) if (keep2[i]) out.push([second[i][0], second[i][1]]);
  return out;
}

/** 頂点数が上限を超えるあいだ、許容を倍にして間引き直す。 */
export function simplifyWithin(loop: ReadonlyArray<PointPx>, tol = SIMPLIFY_TOLERANCE_PX, max = MAX_CONTOUR_VERTICES): PointPx[] {
  let t = tol;
  let out = simplifyClosed(loop, t);
  while (out.length > max) {
    t *= 2;
    out = simplifyClosed(loop, t);
  }
  return out;
}

// ── 補間 ────────────────────────────────────────────────────────────

/**
 * 2 枚の断面（cols×rows の 0/1）から、位置 t（0=a、1=b）の断面の輪郭を作る。
 * どちらかが空なら空を返す（形が無いので補間できない）。
 */
export function interpolateShape(
  a: Uint8Array, b: Uint8Array, cols: number, rows: number, t: number, tolerancePx = SIMPLIFY_TOLERANCE_PX,
): InterpolatedShape {
  let x0 = cols, y0 = rows, x1 = -1, y1 = -1;
  let na = 0, nb = 0;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const i = y * cols + x;
      if (a[i]) na++;
      if (b[i]) nb++;
      if (a[i] || b[i]) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (na === 0 || nb === 0) return { contours: [], holes: 0 };
  // 作業域 = 2 枚の和の外接箱 + 余白（画像の外へ出てよい。外側は常に「外」）
  const ox = x0 - PAD, oy = y0 - PAD;
  const w = x1 - x0 + 1 + 2 * PAD, h = y1 - y0 + 1 + 2 * PAD;
  const sub = (m: Uint8Array): Uint8Array => {
    const o = new Uint8Array(w * h);
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (m[y * cols + x]) o[(y - oy) * w + (x - ox)] = 1;
    return o;
  };
  const da = signedDistance(sub(a), w, h);
  const db = signedDistance(sub(b), w, h);
  const f = new Float64Array(w * h);
  for (let i = 0; i < f.length; i++) f[i] = (1 - t) * da[i] + t * db[i];
  const loops = isoContours(f, w, h, ox, oy);
  const outers: Array<{ loop: PointPx[]; area: number }> = [];
  let holes = 0;
  for (const loop of loops) {
    const area = signedArea(loop);
    if (area < 0) outers.push({ loop, area: -area });
    else holes++;
  }
  outers.sort((p, q) => q.area - p.area);
  return { contours: outers.map((o) => simplifyWithin(o.loop, tolerancePx)), holes };
}

// ── 計画（どのスライスを、どのキーの組から、どの t で作るか） ────────────

export interface InterpKey {
  /** 呼び出し側が持つ識別子（ROI の UID）。 */
  id: string;
  /** スタック内の番号。 */
  sliceIndex: number;
}

export interface InterpTarget {
  /** 補間元の 2 つのキー（a のほうがスライス番号が小さい）。 */
  a: InterpKey;
  b: InterpKey;
  sliceIndex: number;
  /** 0=a、1=b。法線方向の距離の比。 */
  t: number;
}

export interface InterpPlan {
  targets: InterpTarget[];
  /** 既に ROI があるのでスキップしたスライスの数。 */
  skippedExisting: number;
  /** 同じスライスに 2 つ以上のキーがあり、対象から外したスライス番号。 */
  duplicateSlices: number[];
}

/**
 * 計画を立てる（純関数）。キーを**スライス位置の順**に並べ、隣り合うキーの組ごとに、間のスライスへ t を割り当てる。
 *
 * @param sliceZ 各スライスの法線方向の位置（mm。患者座標 LPS で IPP·法線）。**スライス番号ではなく距離**で t を出す
 *               ので、間隔が不均一でも正しい。
 * @param hasRoi そのスライスに（キー以外の）ROI が既にあるか。あれば上書きも追加もしない。
 */
export function planInterpolation(
  keys: ReadonlyArray<InterpKey>,
  sliceZ: ReadonlyArray<number>,
  hasRoi: (sliceIndex: number) => boolean,
): InterpPlan {
  const bySlice = new Map<number, InterpKey[]>();
  for (const k of keys) bySlice.set(k.sliceIndex, [...(bySlice.get(k.sliceIndex) ?? []), k]);
  const duplicateSlices = [...bySlice.entries()].filter(([, v]) => v.length > 1).map(([s]) => s).sort((p, q) => p - q);
  const single = [...bySlice.entries()]
    .filter(([, v]) => v.length === 1)
    .map(([, v]) => v[0])
    .filter((k) => Number.isFinite(sliceZ[k.sliceIndex]))
    .sort((p, q) => sliceZ[p.sliceIndex] - sliceZ[q.sliceIndex]);
  const targets: InterpTarget[] = [];
  let skippedExisting = 0;
  for (let n = 0; n + 1 < single.length; n++) {
    const a = single[n], b = single[n + 1];
    const lo = Math.min(a.sliceIndex, b.sliceIndex), hi = Math.max(a.sliceIndex, b.sliceIndex);
    const za = sliceZ[a.sliceIndex], zb = sliceZ[b.sliceIndex];
    if (zb === za) continue;
    for (let s = lo + 1; s < hi; s++) {
      const zs = sliceZ[s];
      if (!Number.isFinite(zs)) continue;
      if (hasRoi(s)) { skippedExisting++; continue; }
      targets.push({ a, b, sliceIndex: s, t: (zs - za) / (zb - za) });
    }
  }
  return { targets, skippedExisting, duplicateSlices };
}
