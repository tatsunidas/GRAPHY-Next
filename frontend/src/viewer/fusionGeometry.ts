/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 重ね合わせの幾何（2D と MPR・Slicer で同じものを使う）。 */
import type { SeriesLayoutDto } from "../api";
import { sliceShifts } from "./fusionEngine";
import {
  composeTransforms,
  isZeroAdjust,
  manualAdjustToTransform,
  type ManualAdjust,
  type Vec3,
  type WorldTransform,
} from "./regTransform";

export interface FgSkeleton {
  iop: [number, number, number, number, number, number];
  pixelSpacingCol: number;
  pixelSpacingRow: number;
  cols: number;
  rows: number;
  zSpatialByZ: Map<number, [number, number, number]>;
}

/** SeriesLayoutDto の zSpatial と IOP から FusionVolume のスケルトンを構築（ピクセルなし）。`manual` は手入力の画素間隔。 */
export function buildFgSkeleton(dto: SeriesLayoutDto, manual?: { col?: number; row?: number } | null): FgSkeleton | null {
  if (!dto.imageOrientationPatient || !dto.zSpatial?.length) return null;
  const zSpatialByZ = new Map<number, [number, number, number]>();
  for (const s of dto.zSpatial) zSpatialByZ.set(s.z, s.imagePositionPatient);
  return {
    iop: dto.imageOrientationPatient,
    pixelSpacingCol: dto.pixelSpacingCol || manual?.col || 1,
    pixelSpacingRow: dto.pixelSpacingRow || manual?.row || 1,
    cols: dto.imageWidth || 512,
    rows: dto.imageHeight || 512,
    zSpatialByZ,
  };
}

/**
 * 前景に当てる fixed(背景) world → moving(前景) world の変換（恒等なら null）。
 * 自動（registration）→ 手動（adjust）の順。手動の回転中心は前景ボリュームの中心。
 */
export function fusionTransform(
  fg: FgSkeleton,
  adjust: ManualAdjust | null | undefined,
  registration: WorldTransform | null | undefined,
): WorldTransform | null {
  let manual: WorldTransform | null = null;
  if (!isZeroAdjust(adjust)) {
    const fRr = [fg.iop[0], fg.iop[1], fg.iop[2]];
    const fRc = [fg.iop[3], fg.iop[4], fg.iop[5]];
    const fRs = [fRr[1] * fRc[2] - fRr[2] * fRc[1], fRr[2] * fRc[0] - fRr[0] * fRc[2], fRr[0] * fRc[1] - fRr[1] * fRc[0]];
    const sortedZ = [...fg.zSpatialByZ.entries()].sort((a, b) => a[0] - b[0]);
    const ipp0 = sortedZ[0][1];
    let minW = Infinity, maxW = -Infinity;
    for (const [, p] of sortedZ) {
      const w = (p[0] - ipp0[0]) * fRs[0] + (p[1] - ipp0[1]) * fRs[1] + (p[2] - ipp0[2]) * fRs[2];
      if (w < minW) minW = w;
      if (w > maxW) maxW = w;
    }
    const halfU = ((fg.cols - 1) / 2) * fg.pixelSpacingCol;
    const halfV = ((fg.rows - 1) / 2) * fg.pixelSpacingRow;
    const midW = (minW + maxW) / 2;
    // 傾いた前景は、先頭と末尾の面内のずれの中ほどが中心（位置合わせの記録の再生・演算の保存と同じ点）。
    const shifts = sliceShifts({
      iop: fg.iop, pixelSpacingCol: fg.pixelSpacingCol, pixelSpacingRow: fg.pixelSpacingRow, cols: fg.cols, rows: fg.rows,
      slices: sortedZ.map(([, ipp]) => ({ ipp, pixels: [], slope: 1, intercept: 0 })),
    });
    const midU = halfU + (shifts ? (shifts.u[shifts.u.length - 1] / 2) * fg.pixelSpacingCol : 0);
    const midV = halfV + (shifts ? (shifts.v[shifts.v.length - 1] / 2) * fg.pixelSpacingRow : 0);
    const center: Vec3 = [
      ipp0[0] + midU * fRr[0] + midV * fRc[0] + midW * fRs[0],
      ipp0[1] + midU * fRr[1] + midV * fRc[1] + midW * fRs[1],
      ipp0[2] + midU * fRr[2] + midV * fRc[2] + midW * fRs[2],
    ];
    manual = manualAdjustToTransform(adjust!, center);
  }
  if (!registration && !manual) return null;
  const composed = composeTransforms(registration, manual);
  return composed.kind === "identity" ? null : composed;
}

/**
 * 背景の 1 断面を描くのに読む前景のスライス（`wPos` の添字、昇順）。`wLo`〜`wHi` は背景の断面が掛かる法線の位置。
 * 近傍に加えて、その範囲を挟むスライスを必ず含める（間隔が不均一だと、隣が近傍の幅より遠いことがある）。
 */
export function fusionSliceIndices(wPos: readonly number[], wCenter: number, dev: number, wLo: number, wHi: number): number[] {
  const n = wPos.length;
  if (n === 0) return [];
  const spacing = n > 1 ? Math.abs(wPos[1] - wPos[0]) : 5;
  const threshold = Math.max(spacing * 2, 10) + dev; // mm
  const picked = new Set<number>();
  for (let i = 0; i < n; i++) if (Math.abs(wPos[i] - wCenter) <= threshold) picked.add(i);
  if (picked.size === 0) {
    let best = 0;
    for (let i = 1; i < n; i++) if (Math.abs(wPos[i] - wCenter) < Math.abs(wPos[best] - wCenter)) best = i;
    for (const i of [best - 1, best, best + 1]) if (i >= 0 && i < n) picked.add(i);
  }
  let first = 0;
  while (first + 1 < n && wPos[first + 1] <= wLo) first++;
  let last = n - 1;
  while (last - 1 >= 0 && wPos[last - 1] >= wHi) last--;
  for (let i = first; i <= last; i++) picked.add(i);
  return [...picked].sort((a, b) => a - b);
}
