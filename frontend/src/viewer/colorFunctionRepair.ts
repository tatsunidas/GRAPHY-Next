/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 2D の StackViewport の色関数（黒→白などの対応表）は、幅 0 の窓が一度でも当たると節点が 1 点に潰れ、
 * 次に範囲を変えると位置が NaN になって、以後のどの画像も 2 値のままになる。壊れているときだけ作り直す。
 */
import { utilities } from "@cornerstonejs/core";

import { openRange, type VoiRange } from "./voiFunction";

interface ColorFunction {
  getRange(): number[];
}

export interface RepairableViewport {
  getProperties(): unknown;
  getTransferFunction?: () => ColorFunction | null | undefined;
  setVOI?: (range: VoiRange, options: { suppressEvents: boolean; forceRecreateLUTFunction: boolean }) => void;
  setProperties(properties: { colormap: unknown }, suppressEvents?: boolean): void;
}

export function isColorFunctionUsable(tf: ColorFunction): boolean {
  const [lo, hi] = tf.getRange();
  return Number.isFinite(lo) && Number.isFinite(hi) && hi > lo;
}

/**
 * 窓が潰れているか色関数が壊れていれば、開いた範囲で作り直し、LUT と反転を当て直す。
 * @returns 作り直したら true。
 */
export function repairColorFunction(
  vp: RepairableViewport,
  invert: (tf: unknown) => void = (tf) => utilities.invertRgbTransferFunction(tf as never),
): boolean {
  const props = vp.getProperties() as { voiRange?: VoiRange; colormap?: unknown; invert?: boolean } | undefined;
  const range = props?.voiRange;
  if (!range || !Number.isFinite(range.lower) || !Number.isFinite(range.upper)) return false;
  const tf = vp.getTransferFunction?.();
  if (!tf || !vp.setVOI) return false;
  const opened = openRange(range);
  if (opened === range && isColorFunctionUsable(tf)) return false;
  // 作り直すと反転は cornerstone が当てる。LUT を当て直すと反転が落ちるので、その後でもう一度反転する。
  vp.setVOI(opened, { suppressEvents: true, forceRecreateLUTFunction: true });
  if (props?.colormap) {
    vp.setProperties({ colormap: props.colormap }, true);
    if (props.invert) invert(vp.getTransferFunction?.());
  }
  return true;
}
