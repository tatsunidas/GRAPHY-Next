/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 向きの情報が無い画像（超音波・XA の動画など）で、塗り（labelmap）を元のフレームとだけ対応させる。
 *
 * `@cornerstonejs/core`（3.33.5）の `StackViewport.matchImagesForOverlay` は、向きが無いと行数・列数が同じだけで
 * 一致とみなす。そのため全フレームの labelmap が全フレームに対応付き、(1) 重なって表示され、塗り先が最後のフレームになり、
 * (2) 描画対象がフレーム送りをまたいで残って、差し替わった画像の後ろに描かれる（画面から消える）。
 *
 * vite の置換ではなくここで差し替えるのは、開発起動では core が事前バンドルされ、置換が当たらないため。
 */
import { cache, metaData, StackViewport } from "@cornerstonejs/core";

type Match = (currentImageId: string, overlayImageId: string) => string | undefined;

const INSTALLED = Symbol.for("graphy.overlayMatch");

const hasOrientation = (imageId: string): boolean =>
  !!(metaData.get("imagePlaneModule", imageId) as { imageOrientationPatient?: unknown } | undefined)?.imageOrientationPatient;

export function installOverlayMatch(): void {
  const proto = StackViewport.prototype as unknown as { matchImagesForOverlay?: Match; [INSTALLED]?: true };
  if (proto[INSTALLED]) return;
  const original = proto.matchImagesForOverlay;
  // 版を上げて無くなったら、黙って効かなくせず初期化を止める（overlayMatch.test.ts でも落ちる）。
  if (!original) throw new Error("overlayMatch: StackViewport.matchImagesForOverlay がありません（@cornerstonejs/core の版を確認）");
  proto.matchImagesForOverlay = function (this: unknown, currentImageId: string, overlayImageId: string) {
    const source = cache.getImage(overlayImageId)?.referencedImageId;
    if (source && source !== currentImageId && !(hasOrientation(overlayImageId) && hasOrientation(currentImageId))) {
      return undefined;
    }
    return original.call(this, currentImageId, overlayImageId);
  };
  proto[INSTALLED] = true;
}
