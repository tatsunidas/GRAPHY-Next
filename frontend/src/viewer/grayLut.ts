/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 色の表が灰色の傾き（番号と同じ明るさ）か。灰色なら階調を当ててよい。 */
export function isGrayLut(lut: { r: number[]; g: number[]; b: number[] }): boolean {
  return lut.r.length >= 256 && lut.r.every((v, i) => v === i && lut.g[i] === i && lut.b[i] === i);
}
