/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 塗り（マスク）の中を値の範囲で絞る純関数。範囲の端は含み、片側は開けられる。 */
import { isSegmentForeground, type MaskSliceInput } from "./maskStatsCore";
import { isPaddingValue } from "./pixelPadding";

export type RangeSelection =
  | { ok: true; slices: Uint8Array[]; selected: number; total: number }
  | { ok: false; reason: "range" | "missing-values" | "empty-mask" };

export function isValidRange(lo: number | null, hi: number | null): boolean {
  if (lo === null && hi === null) return false;
  if (lo !== null && !Number.isFinite(lo)) return false;
  if (hi !== null && !Number.isFinite(hi)) return false;
  return lo === null || hi === null || lo <= hi;
}

/**
 * `values` が読めない前景スライスが 1 枚でもあれば、部分的な結果を作らない。
 * 有限でない値は範囲に入れない。`excludePadding` のときは余白の画素も入れない（分母 `total` は塗り全体）。
 */
export function selectByValueRange(
  inputs: MaskSliceInput[],
  lo: number | null,
  hi: number | null,
  segmentIndex?: number,
  excludePadding = false,
): RangeSelection {
  if (!isValidRange(lo, hi)) return { ok: false, reason: "range" };
  let selected = 0;
  let total = 0;
  const slices: Uint8Array[] = [];
  for (const s of inputs) {
    const out = new Uint8Array(s.labels.length);
    for (let i = 0; i < s.labels.length; i++) {
      if (!isSegmentForeground(s.labels[i], segmentIndex)) continue;
      total++;
      if (!s.values || i >= s.values.length) return { ok: false, reason: "missing-values" };
      const v = s.values[i];
      if (!Number.isFinite(v)) continue;
      if (excludePadding && isPaddingValue(Math.fround(v), s.padding)) continue;
      if ((lo !== null && v < lo) || (hi !== null && v > hi)) continue;
      out[i] = 1;
      selected++;
    }
    slices.push(out);
  }
  if (total === 0) return { ok: false, reason: "empty-mask" };
  return { ok: true, slices, selected, total };
}
