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
