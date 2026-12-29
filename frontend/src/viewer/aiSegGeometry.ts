/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 推論サーバーへ送った画像の格子（患者座標 LPS・mm）と、表示中のスタック・画面の座標の対応（DOM に依存しない）。
 */
import { imageToWorldOnPlane, type PlaneGeometry } from "./imageCoords";

export interface AiGrid {
  dims: [number, number, number]; // [列, 行, スライス]
  spacing: [number, number, number]; // [列の間隔, 行の間隔, スライス]
  ipp: [number, number, number];
  iop: number[];
  sliceStep: [number, number, number];
}

export interface StackPlane extends PlaneGeometry {
  rows?: number | null;
  columns?: number | null;
}

/** 位置・向き・間隔の食い違いの許容（画素間隔に対する割合）。 */
const TOL = 0.5;

/** その画像が格子の何枚目か。格子と大きさ・向き・位置が合わなければ null。 */
export function sliceIndexOf(grid: AiGrid, p: StackPlane): number | null {
  const [nx, ny, nz] = grid.dims;
  if (Number(p.columns) !== nx || Number(p.rows) !== ny) return null;
  const iop = [...Array.from(p.rowCosines), ...Array.from(p.columnCosines)];
  if (iop.length !== 6 || iop.some((v, i) => !(Math.abs(v - grid.iop[i]) <= 1e-3))) return null;
  const tol = TOL * Math.min(grid.spacing[0], grid.spacing[1]);
  if (!(Math.abs(Number(p.columnPixelSpacing) - grid.spacing[0]) * nx <= tol)) return null;
  if (!(Math.abs(Number(p.rowPixelSpacing) - grid.spacing[1]) * ny <= tol)) return null;
  const s = grid.sliceStep;
  const d = [0, 1, 2].map((q) => p.imagePositionPatient[q] - grid.ipp[q]);
  const len2 = s[0] * s[0] + s[1] * s[1] + s[2] * s[2];
  const k = len2 > 0 ? Math.round((d[0] * s[0] + d[1] * s[1] + d[2] * s[2]) / len2) : 0;
  if (k < 0 || k >= nz) return null;
  const rest = Math.hypot(d[0] - k * s[0], d[1] - k * s[1], d[2] - k * s[2]);
  return rest <= tol ? k : null;
}

/** 画像の連続座標（画素 i は [i, i+1)）→ 画面の座標の 1 次変換。 */
export interface Affine {
  o: [number, number];
  u: [number, number]; // 列が 1 増えるときの画面の移動
  v: [number, number]; // 行が 1 増えるときの画面の移動
}

/** 画像の 3 隅を画面へ写して作る（回転・反転・拡大を含む）。 */
export function affineOf(
  plane: PlaneGeometry,
  cols: number,
  rows: number,
  worldToCanvas: (w: [number, number, number]) => ArrayLike<number>,
): Affine {
  const at = (x: number, y: number) => worldToCanvas(imageToWorldOnPlane(plane, [x, y]));
  const o = at(0, 0), a = at(cols, 0), b = at(0, rows);
  return {
    o: [o[0], o[1]],
    u: [(a[0] - o[0]) / cols, (a[1] - o[1]) / cols],
    v: [(b[0] - o[0]) / rows, (b[1] - o[1]) / rows],
  };
}

export function toCanvas(m: Affine, x: number, y: number): [number, number] {
  return [m.o[0] + m.u[0] * x + m.v[0] * y, m.o[1] + m.u[1] * x + m.v[1] * y];
}

export function toImage(m: Affine, cx: number, cy: number): [number, number] {
  const det = m.u[0] * m.v[1] - m.v[0] * m.u[1];
  const dx = cx - m.o[0], dy = cy - m.o[1];
  return [(dx * m.v[1] - m.v[0] * dy) / det, (m.u[0] * dy - dx * m.u[1]) / det];
}

/** 1 ボクセルの体積（mm³）。傾いた撮影では、面の法線方向の間隔を使う。 */
export function voxelVolumeMm3(g: AiGrid): number {
  const r = g.iop.slice(0, 3), c = g.iop.slice(3, 6);
  const n = [r[1] * c[2] - r[2] * c[1], r[2] * c[0] - r[0] * c[2], r[0] * c[1] - r[1] * c[0]];
  const depth = Math.abs(g.sliceStep[0] * n[0] + g.sliceStep[1] * n[1] + g.sliceStep[2] * n[2]) || g.spacing[2];
  return g.spacing[0] * g.spacing[1] * depth;
}

/** 長い線を、端を残して間引く（なぞりの点の数に上限がある）。 */
export function thinPath<T>(path: T[], max: number): T[] {
  if (path.length <= max) return path;
  return Array.from({ length: max }, (_, i) => path[Math.round((i * (path.length - 1)) / (max - 1))]);
}
