/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 3D 窓のボリュームを校正値（SUV など）の空間へ換算する純関数。
 *
 * 3D 窓は 2D と別の窓なので、2D の校正（`suvStore`）を共有しない。2D が起動コンテキストで渡した
 * `scale`（値 = モダリティ値 × scale）を、vtk に渡す画素へ **1 か所だけ**で掛ける。
 * 校正の値は 2D と同じ `pixelCalibration` 系の係数なので、2D の範囲・単位と一致する。
 */
import type { VolumeHistogram } from "./volumeRender";

/**
 * 画素に scale を掛けた Float32 の新しい配列を返す（元の配列は書き換えない）。
 * `vtkImageDataFromVolume` の元は、streaming では毎回作るコピーだが、補間で作ったローカルボリュームでは
 * キャッシュの配列そのもの（`volumeHistogram` などが読む）になり得る。どちらかを見分けて分岐するより、
 * 常に新しい配列にして、キャッシュを二重に換算しない。Int16 も丸めずに持てる。
 * scale が 1 や不正（有限でない・0 以下）のときは何もせず、そのまま返す。
 */
export function scaleScalars(arr: ArrayLike<number>, scale: number): ArrayLike<number> {
  if (!Number.isFinite(scale) || scale <= 0 || scale === 1) return arr;
  const out = new Float32Array(arr.length);
  for (let i = 0; i < arr.length; i++) out[i] = arr[i] * scale;
  return out;
}

/** ヒストグラムの値の空間を換算する（頻度はそのまま、範囲だけ scale 倍）。scale>0 前提で向きは変わらない。 */
export function scaleHistogram(h: VolumeHistogram | null, scale: number): VolumeHistogram | null {
  if (!h || !Number.isFinite(scale) || scale <= 0 || scale === 1) return h;
  return { counts: h.counts, min: h.min * scale, max: h.max * scale };
}
