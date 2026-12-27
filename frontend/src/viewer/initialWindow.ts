/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 画像を開いたときに、DICOM の窓をそのまま使うか、値から求め直すか（2D・MPR・融合で共通）。
 *
 * DICOM の窓を使うのが原則。求め直すのは次の 2 つだけ:
 *  - 窓が、シリーズの値域（開いたスライスと、等間隔に最大 16 枚。余白の画素は数えない）とまったく交わらない
 *  - Rescale の傾きが小さすぎて、格納値の全範囲を使っても窓の 1 階調に満たない（値域が潰れる）
 * 部分的にでも交わる窓と、開いたスライスだけが空の場合は変えない。
 * 値はすべてモダリティ値（SUV を掛けない値）の空間。純関数と、読み込みを引数で受ける非同期の関数。
 */
import { autoWindowFromScalars, DISPLAY_GRAY_LEVELS } from "./autoWindow";
import { FLAT_GUARD_WIDTH, sampleSliceIndices, SERIES_SAMPLE_COUNT } from "./flatSliceWindow";
import { dataRangeWithoutPadding, type ValueRange } from "./pixelPadding";
import { rangeFromWindow, windowOverlaps, type VoiRange } from "./voiFunction";
import type { WindowFallbackReason } from "./windowSource";

/** 自動の窓を求めるために、1 枚から拾う画素数の上限（全体で 200 万点まで）。 */
const SAMPLES_PER_SLICE = Math.floor(2_000_000 / SERIES_SAMPLE_COUNT);

/**
 * 格納値の全範囲（BitsStored）を傾きで変換しても、窓の 1 階調（幅 / 256）に満たないか。
 * 満たなければ、画素が何であってもこの窓では濃淡が出ない。
 */
export function rescaleCollapses(slope: number | undefined, bitsStored: number | undefined, width: number): boolean {
  if (slope === undefined || !Number.isFinite(slope) || slope === 0) return false;
  if (!bitsStored || !(bitsStored > 0) || !(width > 0)) return false;
  return Math.abs(slope) * (2 ** bitsStored - 1) < width / DISPLAY_GRAY_LEVELS;
}

/** 開いたスライスだけで DICOM の窓を使うと決められるか。false ならシリーズの値域を調べる。 */
export function headerWindowUsable(header: VoiRange, open: ValueRange | null, collapsed: boolean): boolean {
  return !collapsed && (!open || windowOverlaps(header, open));
}

/** シリーズの値域を見た判定。null は DICOM の窓のまま。 */
export function headerFallbackReason(header: VoiRange, series: ValueRange | null, collapsed: boolean): WindowFallbackReason | null {
  if (!series) return null;
  if (collapsed && series.hi > series.lo) return "collapsed";
  return windowOverlaps(header, series) ? null : "no-overlap";
}

export interface SliceValues {
  readonly values: ArrayLike<number>;
  readonly padding?: ValueRange | null;
}

export interface SeriesSample {
  /** 余白を除いた値域の和集合。 */
  readonly range: ValueRange | null;
  /** 余白を除いた値の標本。 */
  readonly values: Float32Array;
}

/** シリーズから等間隔に最大 16 枚を読み、値域と標本を作る。古くなったら null。 */
export async function sampleSeries(
  imageIds: readonly string[],
  read: (imageId: string) => Promise<SliceValues | null>,
  isStale: () => boolean = () => false,
): Promise<SeriesSample | null> {
  const picked: number[] = [];
  let lo = Infinity;
  let hi = -Infinity;
  for (const i of sampleSliceIndices(imageIds.length)) {
    if (isStale()) return null;
    const slice = await read(imageIds[i]);
    if (!slice) continue;
    const { values, padding } = slice;
    const r = dataRangeWithoutPadding(values, padding);
    if (!r) continue;
    lo = Math.min(lo, r.lo);
    hi = Math.max(hi, r.hi);
    const step = Math.max(1, Math.ceil(values.length / SAMPLES_PER_SLICE));
    for (let k = 0; k < values.length; k += step) {
      const v = values[k];
      if (Number.isFinite(v) && !(padding && v >= padding.lo && v <= padding.hi)) picked.push(v);
    }
  }
  if (isStale()) return null;
  return { range: lo <= hi ? { lo, hi } : null, values: Float32Array.from(picked) };
}

/** 標本の自動の窓の範囲。標本の分布で作れなければ値域、値が一様なら、その値を中心にした最小の幅。 */
export function seriesAutoRange(sample: SeriesSample): VoiRange | null {
  if (!sample.range) return null;
  const w = autoWindowFromScalars(sample.values);
  if (w) return { lower: w.center - w.width / 2, upper: w.center + w.width / 2 };
  const { lo, hi } = sample.range;
  return hi > lo ? { lower: lo, upper: hi } : rangeFromWindow(lo, FLAT_GUARD_WIDTH, "LINEAR");
}

/** シリーズの値に幅があるときの自動の窓の範囲。無ければ null。 */
export async function seriesSpreadRange(
  imageIds: readonly string[],
  read: (imageId: string) => Promise<SliceValues | null>,
  isStale: () => boolean = () => false,
): Promise<VoiRange | null> {
  const sample = await sampleSeries(imageIds, read, isStale);
  return sample?.range && sample.range.hi > sample.range.lo ? seriesAutoRange(sample) : null;
}

/** DICOM の窓を使えないときの、代わりの窓と理由。使えるなら null。 */
export async function resolveHeaderFallback(deps: {
  header: VoiRange;
  collapsed: boolean;
  imageIds: readonly string[];
  read: (imageId: string) => Promise<SliceValues | null>;
  isStale?: () => boolean;
}): Promise<{ range: VoiRange; reason: WindowFallbackReason; data: ValueRange } | null> {
  const sample = await sampleSeries(deps.imageIds, deps.read, deps.isStale);
  if (!sample) return null;
  const reason = headerFallbackReason(deps.header, sample.range, deps.collapsed);
  const range = reason ? seriesAutoRange(sample) : null;
  return reason && range ? { range, reason, data: sample.range! } : null;
}
