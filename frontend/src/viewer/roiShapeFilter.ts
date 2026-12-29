/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 整形の窓の「島」と「なめらかにする」を、塗り ROI の読み書きにつなぐ。 */
import type { IslandInput } from "./islands";
import type { SmoothInput } from "./smoothing";
import { amountOf, type MorphAmount, type MorphSource } from "./roiMorphology";

export type SizeUnit = "mm3" | "mm2" | "voxel" | "px2";
export type Problem3d = "single" | "duplicates" | "uneven" | "uncalibrated" | "orientation" | "shear" | "noPosition";

function orderOf(src: MorphSource): number[] {
  return src.context.geometry.order;
}

/** 3D で隣のスライスをつなげない理由（傾き・不等間隔は、つながりの判定には響かない）。 */
export function islandProblem3d(src: MorphSource): Problem3d | null {
  if (src.stack.length < 2) return "single";
  return src.context.geometry.kind === "duplicates" ? "duplicates" : null;
}

/** 大きさの単位。mm の体積が出せない並びでは 3D は画素の数。 */
export function islandUnit(src: MorphSource, dim: "2d" | "3d"): SizeUnit {
  if (dim === "2d") return src.context.spacingKnown ? "mm2" : "px2";
  return amountOf(src, src.input.fg).volumeMl === undefined ? "voxel" : "mm3";
}

export function islandRequest(src: MorphSource, dim: "2d" | "3d"): { input: IslandInput; voxelSizes: number[] } {
  const { fg, cols, rows, depth } = src.input;
  const order = orderOf(src);
  const unit = islandUnit(src, dim);
  const area = src.context.colSp * src.context.rowSp;
  const voxelSizes = new Array<number>(depth).fill(unit === "mm2" ? area : 1);
  if (unit === "mm3") order.forEach((slice, k) => (voxelSizes[slice] = area * src.context.geometry.widths[k]));
  return { input: { fg, cols, rows, depth, order }, voxelSizes };
}

/** なめらかにするときに 3D で扱えない理由。距離を測るので、等間隔でまっすぐな並びに限る。 */
export function smoothProblem3d(src: MorphSource): Problem3d | null {
  if (src.problem3d) return src.problem3d;
  return src.context.geometry.kind === "uniform" ? null : "uneven";
}

export function smoothInput(src: MorphSource, labels: Uint8Array, dim: "2d" | "3d"): SmoothInput {
  const { cols, rows, depth } = src.input;
  const g = src.context.geometry;
  return {
    labels, cols, rows, depth,
    colSpacing: src.input.colSpacing,
    rowSpacing: src.input.rowSpacing,
    sliceSpacing: dim === "3d" ? (g.positions[depth - 1] - g.positions[0]) / (depth - 1) : undefined,
    order: orderOf(src),
  };
}

/** 複数の塗りを番号の地図にまとめる。重なりがある・並びが違うときは null。 */
export function combineSources(sources: ReadonlyArray<MorphSource>): Uint8Array | null {
  const first = sources[0];
  const out = new Uint8Array(first.input.fg.length);
  for (let n = 0; n < sources.length; n++) {
    const s = sources[n];
    if (s.input.cols !== first.input.cols || s.input.rows !== first.input.rows || s.stack.join() !== first.stack.join()) return null;
    for (let i = 0; i < out.length; i++) {
      if (!s.input.fg[i]) continue;
      if (out[i]) return null;
      out[i] = n + 1;
    }
  }
  return out;
}

export function pickLabel(labels: Uint8Array, label: number): Uint8Array {
  const out = new Uint8Array(labels.length);
  for (let i = 0; i < labels.length; i++) if (labels[i] === label) out[i] = 1;
  return out;
}

export function sumAmounts(sources: ReadonlyArray<MorphSource>, fgs: ReadonlyArray<Uint8Array>): MorphAmount {
  const parts = sources.map((s, i) => amountOf(s, fgs[i]));
  const voxels = parts.reduce((n, p) => n + p.voxels, 0);
  return parts.every((p) => p.volumeMl !== undefined)
    ? { voxels, volumeMl: parts.reduce((n, p) => n + p.volumeMl!, 0) }
    : { voxels };
}
