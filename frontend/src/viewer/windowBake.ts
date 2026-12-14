/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 表示条件（W/L・白黒反転）を 8bit に焼き込む純関数（画像書き出し用）。XA の PNG 書き出しの applyWindow とは、丸めと反転の順序が違う（あちらは挙動を変えない）。

/** 焼き込みに使う表示条件。 */
export interface BakeWindow {
  windowCenter: number;
  windowWidth: number;
  invert: boolean;
}

/** 値域 [center-width/2, center+width/2] を 0..255 に線形写像する（VOI の焼き込み）。 */
export function applyWindow(
  values: Float32Array,
  win: BakeWindow,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(values.length);
  const half = win.windowWidth / 2;
  const lo = win.windowCenter - half;
  const range = win.windowWidth;
  for (let i = 0; i < values.length; i++) {
    let v = range > 0 ? ((values[i] - lo) * 255) / range : 0;
    if (v < 0) v = 0;
    else if (v > 255) v = 255;
    // 先に 8bit へ丸めてから反転する（255−丸め値。反転なしの画像と画素ごとに補い合う）。
    out[i] = v;
    if (win.invert) out[i] = 255 - out[i];
  }
  return out;
}
