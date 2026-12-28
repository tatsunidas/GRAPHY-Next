/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 窓（center / width）と、描画に渡す範囲（voiRange = lower / upper）の変換。
 *
 * - LINEAR / LINEAR_EXACT: 範囲は center ± width/2（DICOM の LINEAR の式とは上端が 1 違うが、2D の表示はこの約束）。
 * - SIGMOID: 描画側（cornerstone の sigmoid の色関数）は、範囲から LINEAR の逆算（w = upper − lower + 1、
 *   c = (lower + upper + 1) / 2）で窓を取り出す。その式に合う範囲を持たせる。このため幅 1 以下の SIGMOID は表せず、
 *   幅をわずかに 1 より大きい値にする。
 */
export type VoiFunction = "LINEAR" | "LINEAR_EXACT" | "SIGMOID";

export interface VoiRange {
  readonly lower: number;
  readonly upper: number;
}

export interface VoiWindow {
  readonly center: number;
  readonly width: number;
}

/** 潰れた窓を開くときの、中心に対する相対の幅と、その下限。 */
export const COLLAPSED_RELATIVE_WIDTH = 1e-6;
export const COLLAPSED_MIN_WIDTH = 1e-12;

/** VOI LUT Function の値（文字列か、その配列）。指定なし・未知の値は LINEAR。 */
export function voiFunctionOf(raw: unknown): VoiFunction {
  const v = Array.isArray(raw) ? raw[0] : raw;
  return v === "LINEAR_EXACT" || v === "SIGMOID" ? v : "LINEAR";
}

/** ビューポートに当たっている階調関数。 */
export function voiFunctionOfViewport(vp: { getProperties?: () => unknown }): VoiFunction {
  try {
    return voiFunctionOf((vp.getProperties?.() as { VOILUTFunction?: unknown } | undefined)?.VOILUTFunction);
  } catch {
    return "LINEAR";
  }
}

/** この中心で、色関数が潰れない最小の幅。 */
export function minWindowWidth(center: number): number {
  return Math.max(Math.abs(center) * COLLAPSED_RELATIVE_WIDTH, COLLAPSED_MIN_WIDTH);
}

export function rangeFromWindow(center: number, width: number, fn: VoiFunction): VoiRange {
  const min = minWindowWidth(center);
  if (fn === "SIGMOID") {
    const w = Math.max(width, 1 + min);
    return { lower: center - w / 2, upper: center + w / 2 - 1 };
  }
  const w = Math.max(width, min);
  return { lower: center - w / 2, upper: center + w / 2 };
}

export function windowFromRange(range: VoiRange, fn: VoiFunction): VoiWindow {
  const offset = fn === "SIGMOID" ? 1 : 0;
  return {
    center: (range.lower + range.upper + offset) / 2,
    width: range.upper - range.lower + offset,
  };
}

/**
 * 範囲が潰れている・逆転しているときに開く。そうでなければ同じ値を返す。
 *
 * cornerstone は LINEAR の窓を c − 0.5 ∓ (w − 1) / 2 にするので、幅 1 以下の窓は潰れるか逆転する。
 * その範囲からは窓（w = upper − lower + 1）が求まるので、2D の約束の c ± w/2 にする。
 */
export function openRange(range: VoiRange): VoiRange {
  if (range.upper > range.lower) return range;
  const { center, width } = windowFromRange(range, "SIGMOID");
  return rangeFromWindow(center, width, "LINEAR");
}

/**
 * 画素値の最小・最大をそのまま窓にする（Slicer・プラグインの再構成）。値が一様なら、その値を中央にした幅 1 の窓。
 */
export function dataRange(min: number, max: number): VoiRange {
  return max > min ? { lower: min, upper: max } : rangeFromWindow(min, 1, "LINEAR_EXACT");
}

/**
 * 窓の範囲が値域と交わるか。交わらない（端が接するだけを含む）と、全画素が同じ明るさになる。
 */
export function windowOverlaps(win: VoiRange, data: { readonly lo: number; readonly hi: number }): boolean {
  return data.hi > win.lower && data.lo < win.upper;
}

/** ドラッグによる窓の変化（幅・中心の増分）を当てた範囲。 */
export function dragRange(range: VoiRange, fn: VoiFunction, dWidth: number, dCenter: number): VoiRange {
  const w = windowFromRange(range, fn);
  return rangeFromWindow(w.center + dCenter, w.width + dWidth, fn);
}
