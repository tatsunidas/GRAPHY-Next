/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 断面の再構成結果の値の扱い（純関数）。元の値がすべて整数なら結果も整数へ丸める（CT の HU など。
 * 保存内容は従来と同じ）。小数を含む元の値は丸めない。
 */
export function isIntegralData(data: ArrayLike<number>): boolean {
  for (let i = 0; i < data.length; i++) if (!Number.isInteger(data[i])) return false;
  return true;
}

export function finishSlice(frame: Float32Array, integral: boolean): Float32Array {
  if (integral) for (let i = 0; i < frame.length; i++) frame[i] = Math.round(frame[i]);
  return frame;
}

/** 窓（実際の量）を、格納値（`(値 − intercept) / slope`）の窓へ写す。 */
export function toneInStored<T extends { window?: { center: number; width: number } | null }>(tone: T | null, slope: number, intercept: number): T | null {
  if (!tone?.window || (slope === 1 && intercept === 0)) return tone;
  const { center, width } = tone.window;
  return { ...tone, window: { ...tone.window, center: (center - intercept) / slope, width: width / slope } };
}
