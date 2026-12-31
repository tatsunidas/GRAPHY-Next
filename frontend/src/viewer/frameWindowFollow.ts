/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 窓が機能グループにある画像（Enhanced）は、送ったフレームの窓に切り替える。
 *
 * <p>切り替えるのは、いまの窓が DICOM の窓（header）のときだけ。利用者が決めた窓・同期で受けた窓・値から
 * 求め直した窓は残る。「既定に戻す」で出自が header に戻れば、追従も戻る。根に窓がある画像は対象外。
 */
import type { Types } from "@cornerstonejs/core";

import { frameWindowOf } from "./enhancedFunctionalGroups";
import { captureVoiBaseline } from "./sync";
import { thickSlabSourceImageId } from "./thickSlab";
import { rangeFromWindow, voiFunctionOfViewport, type VoiRange } from "./voiFunction";
import { getWindowSource } from "./windowSource";

/** そのフレーム（厚みスラブは中心のスライス）の窓。機能グループに窓が無い画像は null。 */
export function followedWindowOf(imageId: string | undefined): { center: number; width: number } | null {
  return imageId ? frameWindowOf(thickSlabSourceImageId(imageId)) : null;
}

/** 追従の対象なら、そのフレームの窓を当てて範囲を返す。当てなければ null。 */
export function followFrameWindow(
  viewport: Types.IStackViewport,
  viewportId: string,
  imageId: string | undefined,
): VoiRange | null {
  const source = getWindowSource(viewport.element);
  if (source?.origin !== "header" || source.reason) return null;
  const w = followedWindowOf(imageId);
  if (!w || !(w.width > 0)) return null;
  const range = rangeFromWindow(w.center, w.width, voiFunctionOfViewport(viewport));
  // 利用者の操作ではないので知らせを出さない（同期した相手と操作の履歴を動かさない）。
  viewport.setProperties({ voiRange: range }, true);
  // シリーズ同期は基準からの変化量を配るので、基準もこのフレームの窓にする。
  captureVoiBaseline(viewportId, viewport);
  return range;
}
