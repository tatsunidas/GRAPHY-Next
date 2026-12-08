/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 塗りの 1 スライス → 手で直せる閉じた輪郭。純関数。
 *
 * <p>形の作り方はスライス間の補間と同じ（符号付き距離の 0 の等値線＝画素の縁を通る線を、間引く）。
 * 画素の階段をそのままなぞる `maskContour.traceMaskContours`（書き出し用）とは目的が違い、角は斜めに落ちる。
 * 穴は閉じた ROI 1 つでは表せないので、輪郭にせず数だけ返す。
 */
import { interpolateShape, type InterpolatedShape } from "./roiInterpolate";

/**
 * 間引きの許容（画素）。間引く前の線は、どの画素中心からも √2/4 ≈ 0.354 以上離れている（角の斜めの辺が最も近い）。
 * それ未満で間引けば、塗り直しても同じ画素に戻る。ただし頂点の上限を超える大きな輪郭は、許容が広がって境界の画素が変わりうる。
 */
export const CONTOUR_TOLERANCE_PX = 0.35;

export function contoursOfMask(mask: Uint8Array, cols: number, rows: number): InterpolatedShape {
  // 同じ形どうしの t=0 の補間は、その形そのもの。
  return interpolateShape(mask, mask, cols, rows, 0, CONTOUR_TOLERANCE_PX);
}
