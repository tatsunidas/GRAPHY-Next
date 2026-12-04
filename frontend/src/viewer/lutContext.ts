/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * LUT 詳細設定エディタに渡す「範囲（校正輝度の最小〜最大）とヒストグラム」を作る。
 *
 * 値は `pixelCalibration`（`readModalitySlice`）経由の校正済みの値だけを使う（CLAUDE.md ルール 2。
 * `getPixelData()` に直接 slope/intercept を掛けない）。シリーズ全体は 2 回読む（1 回目で最小・最大、2 回目でヒストグラム）。
 */
import { readModalitySlice, resolveValueUnit } from "./pixelCalibration";

export interface LutHistogram {
  counts: number[];
  min: number;
  max: number;
}

export interface LutContext {
  lo: number;
  hi: number;
  /** 校正輝度の単位（"HU"・"SUV"・"raw" など）。 */
  unit: string;
  histogram: LutHistogram;
  /** 何枚から作ったか。 */
  slices: number;
  /** いま適用中の組み込み LUT（256 段）。null・省略は Grayscale。色帯の初期値に使う（既定が真っ白にならないように）。 */
  baseLut?: { r: number[]; g: number[]; b: number[] } | null;
  /** いま表示している窓 [lo, hi]（校正値の単位。範囲と同じ）。トーンカーブの初期値にする（最初の編集で窓が置き換わらないように）。 */
  window?: { lo: number; hi: number } | null;
}

export const LUT_HIST_BINS = 256;

/** 有限な値だけの最小・最大。1 つも無ければ null。 */
export function minMaxOf(values: ArrayLike<number>): { min: number; max: number } | null {
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (!Number.isFinite(v)) continue;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return Number.isFinite(min) && Number.isFinite(max) ? { min, max } : null;
}

/** [lo,hi] を bins 等分した度数を counts に足す（範囲外・非有限は数えない。hi ちょうどは最後の階級）。 */
export function addHistogram(counts: number[], values: ArrayLike<number>, lo: number, hi: number): void {
  const bins = counts.length;
  const k = bins / (hi - lo);
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (!(v >= lo && v <= hi)) continue;
    const b = Math.min(bins - 1, Math.floor((v - lo) * k));
    counts[b]++;
  }
}

/** 範囲が潰れている（一様な画像）ときは、編集できるように 1 だけ広げる。 */
export const widenRange = (min: number, max: number): [number, number] => (max > min ? [min, max] : [min, min + 1]);

/** imageId の並びから範囲とヒストグラムを作る。読めたスライスが 0 枚なら null。 */
export async function loadLutContext(imageIds: string[], onProgress?: (done: number, total: number) => void): Promise<LutContext | null> {
  let min = Infinity;
  let max = -Infinity;
  let unit = "";
  let slices = 0;
  for (let i = 0; i < imageIds.length; i++) {
    const s = await readModalitySlice(imageIds[i]);
    onProgress?.(i, imageIds.length * 2);
    if (!s) continue;
    const mm = minMaxOf(s.values);
    if (!mm) continue;
    min = Math.min(min, mm.min);
    max = Math.max(max, mm.max);
    if (slices === 0) unit = resolveValueUnit(imageIds[i]); // 単位は slice.unit ではなく、モダリティ既定まで解決した値（CT なら HU）
    slices++;
  }
  if (slices === 0) return null;
  const [lo, hi] = widenRange(min, max);
  const counts = new Array<number>(LUT_HIST_BINS).fill(0);
  for (let i = 0; i < imageIds.length; i++) {
    const s = await readModalitySlice(imageIds[i]);
    onProgress?.(imageIds.length + i, imageIds.length * 2);
    if (s) addHistogram(counts, s.values, lo, hi);
  }
  return { lo, hi, unit, histogram: { counts, min: lo, max: hi }, slices };
}
