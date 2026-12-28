/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 余白の画素（DICOM の PixelPaddingValue (0028,0120) と PixelPaddingRangeLimit (0028,0121)）。
 *
 * どちらも**格納値**。Value だけなら 1 つの値、RangeLimit もあれば 2 つを両端に含む区間（大小の順は決まっていない）。
 * ここでは区間を小さい順にそろえ、変換後の値（Modality LUT・SUV を当てた値）の区間へ写す。
 * 宣言された値・区間だけを余白とする（画素の並びから推測しない）。
 */

/** 両端を含む値の区間。 */
export interface ValueRange {
  readonly lo: number;
  readonly hi: number;
}

function ordered(a: number, b: number): ValueRange {
  return a <= b ? { lo: a, hi: b } : { lo: b, hi: a };
}

/** 格納値の区間。Value が無ければ余白の宣言なし（RangeLimit だけでは区間にならない）。 */
export function storedPaddingRange(value: number | null | undefined, limit: number | null | undefined): ValueRange | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  if (limit === null || limit === undefined || !Number.isFinite(limit)) return { lo: value, hi: value };
  return ordered(value, limit);
}

/** 格納値から、画素を読んだときの値までの変換。 */
export interface PaddingConversion {
  /** 画素の配列が、格納値に slope・intercept を当てた後の値か（読み込み時に変換済み）。 */
  readonly preScaled: boolean;
  /** 読み込み時の変換（preScaled のときだけ使う）。 */
  readonly slope: number;
  readonly intercept: number;
  /** 画素の配列が単精度の小数か。 */
  readonly floatPixels: boolean;
  /** 画素の配列の値 → 読んだ値（`getModalityCalibration` の scale・offset）。 */
  readonly scale: number;
  readonly offset: number;
}

/**
 * 格納値の区間を、読んだ値（単精度）の区間へ写す。画素と同じ順序で計算して丸めるので、端の値も一致する。
 * 負の傾きでは大小が入れ替わるので、そろえ直す。
 */
export function paddingValueRange(stored: ValueRange, c: PaddingConversion): ValueRange {
  const value = (s: number): number => {
    let px = s;
    if (c.preScaled) {
      px = s * c.slope + c.intercept;
      if (c.floatPixels) px = Math.fround(px);
    }
    return Math.fround(px * c.scale + c.offset);
  };
  return ordered(value(stored.lo), value(stored.hi));
}

export function isPaddingValue(v: number, range: ValueRange | null | undefined): boolean {
  return !!range && v >= range.lo && v <= range.hi;
}

export function countPadding(values: ArrayLike<number>, range: ValueRange | null | undefined): number {
  if (!range) return 0;
  let n = 0;
  for (let i = 0; i < values.length; i++) if (values[i] >= range.lo && values[i] <= range.hi) n++;
  return n;
}

/** 余白の画素を NaN（値なし）にした写し。並びと長さは変えない。 */
export function maskPadding(values: ArrayLike<number>, range: ValueRange): Float32Array {
  const out = new Float32Array(values.length);
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    out[i] = v >= range.lo && v <= range.hi ? NaN : v;
  }
  return out;
}

/** 有限の値の最小・最大（余白を除く）。1 つも無ければ null。 */
export function dataRangeWithoutPadding(values: ArrayLike<number>, range?: ValueRange | null): ValueRange | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (!Number.isFinite(v) || (range && v >= range.lo && v <= range.hi)) continue;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return lo <= hi ? { lo, hi } : null;
}

// ── タグの読み出し（読み込みの層は cornerstoneSetup が登録する） ──

let tagReader: (imageId: string) => ValueRange | null = () => null;

export function setPixelPaddingReader(reader: (imageId: string) => ValueRange | null): void {
  tagReader = reader;
}

/** imageId の画像が宣言する余白（格納値）。無ければ null。 */
export function storedPaddingOf(imageId: string): ValueRange | null {
  return tagReader(imageId);
}
