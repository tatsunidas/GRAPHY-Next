/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * MPR の断面と、推論サーバーへ送った画像の格子（患者座標 LPS・mm）の対応（DOM に依存しない）。
 * 断面は、画面の (x, y) ↔ 世界の {@code origin + x*du + y*dv} の 1 次式で表す。
 */
import type { AiGrid } from "./aiSegGeometry";

export type Vec3 = [number, number, number];

export interface Section {
  origin: Vec3;
  /** 画面の x が 1 増えるときの世界の移動。 */
  du: Vec3;
  dv: Vec3;
}

const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: ArrayLike<number>, b: ArrayLike<number>): Vec3 => [
  a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0],
];
const unit = (a: ArrayLike<number>): Vec3 => {
  const n = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / n, a[1] / n, a[2] / n];
};

/** 患者座標の点 → 連続の添字 [i(列), j(行), k(スライス)]（整数が画素の中心）。傾いた撮影（せん断）も扱う。 */
export function voxelFromWorld(g: AiGrid): (w: ArrayLike<number>) => Vec3 {
  const a = [0, 1, 2].map((q) => g.iop[q] * g.spacing[0]);
  const b = [0, 1, 2].map((q) => g.iop[3 + q] * g.spacing[1]);
  const c = g.sliceStep;
  const det = dot(a, cross(b, c));
  const rows = [cross(b, c), cross(c, a), cross(a, b)].map((r) => r.map((v) => v / det) as Vec3);
  return (w) => {
    const d = [w[0] - g.ipp[0], w[1] - g.ipp[1], w[2] - g.ipp[2]];
    return [dot(rows[0], d), dot(rows[1], d), dot(rows[2], d)];
  };
}

/**
 * 画面の縦横が、どちらも格子の軸（行・列・スライス）の向きに沿うか。箱はこの断面にだけ置ける
 * （斜めの断面の 2 つの角から作る箱は、画面で囲んだ四角と別の範囲になる）。
 */
export function isAlignedSection(g: AiGrid, s: Section): boolean {
  const axes = [g.iop.slice(0, 3), g.iop.slice(3, 6), g.sliceStep].map(unit);
  return [s.du, s.dv].every((v) => axes.some((a) => Math.abs(dot(unit(v), a)) > 1 - 1e-4));
}

/** 世界の点の、断面からの距離 mm。 */
export function distanceToSection(s: Section, w: ArrayLike<number>): number {
  const n = unit(cross(s.du, s.dv));
  return Math.abs(dot(n, [w[0] - s.origin[0], w[1] - s.origin[1], w[2] - s.origin[2]]));
}

/** 断面の画素（幅×高さ）のうち、マスクの中にあるものを {@code color} で塗る。塗った画素数を返す。 */
export function paintSection(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  s: Section,
  g: AiGrid,
  mask: Uint8Array,
  color: readonly number[],
): number {
  const [nx, ny, nz] = g.dims;
  const at = voxelFromWorld(g);
  const step = (x: number, y: number) =>
    at([0, 1, 2].map((q) => s.origin[q] + x * s.du[q] + y * s.dv[q]));
  // 添字は画面の座標の 1 次式なので、3 点から係数を作る
  const o = step(0.5, 0.5), u = step(1.5, 0.5), v = step(0.5, 1.5);
  let painted = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = Math.round(o[0] + (u[0] - o[0]) * x + (v[0] - o[0]) * y);
      const j = Math.round(o[1] + (u[1] - o[1]) * x + (v[1] - o[1]) * y);
      const k = Math.round(o[2] + (u[2] - o[2]) * x + (v[2] - o[2]) * y);
      if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz || !mask[(k * ny + j) * nx + i]) continue;
      rgba.set(color, (y * width + x) * 4);
      painted++;
    }
  }
  return painted;
}

// ---------------------------------------------------------------------------
// 2D ビューアの塗り（ラベルマップ）を、患者座標で MPR・Slicer の断面へ写す。
// 描く値は、元のマスクの番号か 0（最近傍だけ。補間しない）。表示専用で、面積・体積は数えない。
// ---------------------------------------------------------------------------

/** マスクの 1 面のうち、塗りのある矩形だけを切り出したもの。 */
export interface LabelCrop {
  x0: number;
  y0: number;
  w: number;
  h: number;
  data: Uint8Array | Uint16Array;
}

export interface LabelPlane extends LabelCrop {
  /** この面が当たる元画像の鍵（全時相で共有する塗りは全時相ぶん）。 */
  keys: string[];
  rows: number;
  cols: number;
}

export interface SharedSegment {
  value: number;
  color: [number, number, number];
  label: string;
}

/** 2D の窓が渡す、表示中の塗り 1 件。 */
export interface SharedMask {
  id: string;
  segments: SharedSegment[];
  planes: LabelPlane[];
}

/** 断面の元にしたボリュームの、元画像 1 枚の位置（患者座標 LPS・mm）。 */
export interface SourceSlice {
  key: string;
  /** 同じシリーズの画像。連結したシリーズは、それぞれの並びで引く。 */
  group: string;
  ipp: ArrayLike<number>;
  /** 列が増える向き・行が増える向き（IOP）。 */
  row: ArrayLike<number>;
  col: ArrayLike<number>;
  /** 列の間隔・行の間隔。 */
  sx: number;
  sy: number;
  rows: number;
  cols: number;
}

export type MaskProblem = "no-geometry" | "mixed-orientation" | "size-mismatch" | "too-large";

export interface MaskStack {
  segments: SharedSegment[];
  normal: Vec3;
  /** 法線方向の位置の小さい順。 */
  depths: number[];
  slices: Array<SourceSlice & { plane: LabelPlane | null }>;
}

/** 番号を残す（表示しない番号は 0 にする）ための切り出し。塗りが無ければ null。 */
export function cropLabels(data: ArrayLike<number>, cols: number, rows: number, keep: (v: number) => boolean): LabelCrop | null {
  let x0 = cols, y0 = rows, x1 = -1, y1 = -1, max = 0;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const v = data[y * cols + x];
      if (!v || !keep(v)) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      if (v > max) max = v;
    }
  }
  if (x1 < 0) return null;
  const w = x1 - x0 + 1, h = y1 - y0 + 1;
  const out = max > 255 ? new Uint16Array(w * h) : new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const v = data[(y0 + y) * cols + x0 + x];
      if (v && keep(v)) out[y * w + x] = v;
    }
  }
  return { x0, y0, w, h, data: out };
}

/** 切り出した面の (i, j) の番号。矩形の外は 0。 */
export function cropValue(c: LabelCrop, i: number, j: number): number {
  const x = i - c.x0, y = j - c.y0;
  return x < 0 || y < 0 || x >= c.w || y >= c.h ? 0 : c.data[y * c.w + x];
}

/**
 * 塗りを、元画像の並びに当てはめる。元画像に無い面（別のシリーズ・別の時相）は使わない。
 * 位置や向きが決まらないときは描かず、理由を返す。
 */
export function buildMaskStacks(sources: readonly SourceSlice[], masks: readonly SharedMask[]): { stacks: MaskStack[]; problem: MaskProblem | null } {
  const byKey = new Map(sources.map((s) => [s.key, s]));
  const groups = new Map<string, SourceSlice[]>();
  for (const s of sources) {
    let g = groups.get(s.group);
    if (!g) groups.set(s.group, (g = []));
    g.push(s);
  }
  const stacks: MaskStack[] = [];
  let problem: MaskProblem | null = null;
  for (const mask of masks) {
    const perGroup = new Map<string, Map<string, LabelPlane>>();
    for (const plane of mask.planes) {
      for (const key of plane.keys) {
        const s = byKey.get(key);
        if (!s) continue;
        if (s.rows !== plane.rows || s.cols !== plane.cols) {
          problem = "size-mismatch";
          continue;
        }
        let m = perGroup.get(s.group);
        if (!m) perGroup.set(s.group, (m = new Map()));
        m.set(key, plane);
      }
    }
    for (const [group, planes] of perGroup) {
      const list = groups.get(group)!;
      const first = list[0];
      const normal = unit(cross(first.row, first.col));
      const bad = (s: SourceSlice) =>
        !(s.sx > 0 && s.sy > 0) || [0, 1, 2].some((q) => !Number.isFinite(s.ipp[q]));
      if (list.some(bad) || !Number.isFinite(normal[0] + normal[1] + normal[2]) || dot(normal, normal) < 0.5) {
        problem = "no-geometry";
        continue;
      }
      if (list.some((s) => Math.abs(dot(s.row, first.row) - 1) > 1e-4 || Math.abs(dot(s.col, first.col) - 1) > 1e-4)) {
        problem = "mixed-orientation";
        continue;
      }
      const sorted = list.map((s) => ({ s, d: dot(normal, s.ipp) })).sort((a, b) => a.d - b.d);
      stacks.push({
        segments: mask.segments,
        normal,
        depths: sorted.map((x) => x.d),
        slices: sorted.map((x) => ({ ...x.s, plane: planes.get(x.s.key) ?? null })),
      });
    }
  }
  return { stacks, problem };
}

/** 法線方向の位置に一番近いスライス。両端は、隣との間隔の半分まで。外は -1。 */
export function nearestSlice(depths: readonly number[], d: number): number {
  const n = depths.length;
  if (!n) return -1;
  const first = n > 1 ? (depths[1] - depths[0]) / 2 : 0.5;
  const last = n > 1 ? (depths[n - 1] - depths[n - 2]) / 2 : 0.5;
  if (d < depths[0] - first - 1e-6 || d > depths[n - 1] + last + 1e-6) return -1;
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (depths[mid] <= d) lo = mid;
    else hi = mid;
  }
  return d - depths[lo] <= depths[hi] - d ? lo : hi;
}

/** 断面の各画素（中心）の番号。マスクの無い所は 0。 */
export function sampleLabels(stack: MaskStack, width: number, height: number, s: Section): Uint16Array {
  const out = new Uint16Array(width * height);
  const o: Vec3 = [0, 1, 2].map((q) => s.origin[q] + 0.5 * s.du[q] + 0.5 * s.dv[q]) as Vec3;
  const dn = dot(stack.normal, o), nu = dot(stack.normal, s.du), nv = dot(stack.normal, s.dv);
  // 向きは同じなので、面内の座標は画面の座標の 1 次式になる（スライスごとに原点だけが違う）
  const { row, col } = stack.slices[0];
  const a0 = dot(row, o), au = dot(row, s.du), av = dot(row, s.dv);
  const b0 = dot(col, o), bu = dot(col, s.du), bv = dot(col, s.dv);
  const ra = stack.slices.map((x) => dot(x.row, x.ipp));
  const rb = stack.slices.map((x) => dot(x.col, x.ipp));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const k = nearestSlice(stack.depths, dn + nu * x + nv * y);
      if (k < 0) continue;
      const slice = stack.slices[k];
      if (!slice.plane) continue;
      const i = Math.round((a0 + au * x + av * y - ra[k]) / slice.sx);
      const j = Math.round((b0 + bu * x + bv * y - rb[k]) / slice.sy);
      if (i < 0 || j < 0 || i >= slice.cols || j >= slice.rows) continue;
      out[y * width + x] = cropValue(slice.plane, i, j);
    }
  }
  return out;
}

export const MASK_FILL_ALPHA = 0.45;

/** 断面の番号を、番号の色で重ねる（縁は濃く）。塗った画素数を返す。rgba は重ね先（透明でもよい）。 */
export function compositeLabels(
  rgba: Uint8ClampedArray,
  labels: Uint16Array,
  width: number,
  height: number,
  segments: readonly SharedSegment[],
): number {
  const color = new Map(segments.map((s) => [s.value, s.color]));
  let painted = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = y * width + x;
      const v = labels[p];
      if (!v) continue;
      const c = color.get(v);
      if (!c) continue;
      const edge =
        (x > 0 && labels[p - 1] !== v) || (x < width - 1 && labels[p + 1] !== v) ||
        (y > 0 && labels[p - width] !== v) || (y < height - 1 && labels[p + width] !== v);
      const a = edge ? 0.95 : MASK_FILL_ALPHA;
      const o = p * 4;
      const below = rgba[o + 3] / 255;
      const total = a + below * (1 - a);
      for (let q = 0; q < 3; q++) rgba[o + q] = (c[q] * a + rgba[o + q] * below * (1 - a)) / total;
      rgba[o + 3] = total * 255;
      painted++;
    }
  }
  return painted;
}

/** 断面へ全部の塗りを重ねる。塗った画素数（重なりは塗りごとに数える）を返す。 */
export function paintMaskStacks(rgba: Uint8ClampedArray, width: number, height: number, section: Section, stacks: readonly MaskStack[]): number {
  let painted = 0;
  for (const stack of stacks) painted += compositeLabels(rgba, sampleLabels(stack, width, height, section), width, height, stack.segments);
  return painted;
}
