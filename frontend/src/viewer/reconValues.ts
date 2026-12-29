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

/** 表示用の配列。全部が 16bit の整数なら Int16、そうでなければ値を変えずに Float32 のまま。 */
export function displayFramesOf(frames: Float32Array[]): Int16Array[] | Float32Array[] {
  const fits = frames.every((f) => f.every((v) => Number.isInteger(v) && v >= -32768 && v <= 32767));
  return fits ? frames.map((f) => Int16Array.from(f)) : frames;
}
