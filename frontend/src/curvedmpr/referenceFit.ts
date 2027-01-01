/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 参照断面を枠に収める倍率と余白。画素の間隔（mm）の比で描くので、横と縦の倍率は別。 */
export interface ReferenceFit {
  scaleX: number;
  scaleY: number;
  offsetX: number;
  offsetY: number;
}

export function fitReference(
  canvasW: number,
  canvasH: number,
  columns: number,
  rows: number,
  colSpacing: number,
  rowSpacing: number,
): ReferenceFit {
  const mmW = columns * colSpacing;
  const mmH = rows * rowSpacing;
  const pxPerMm = Math.min(canvasW / mmW, canvasH / mmH);
  return {
    scaleX: pxPerMm * colSpacing,
    scaleY: pxPerMm * rowSpacing,
    offsetX: (canvasW - mmW * pxPerMm) / 2,
    offsetY: (canvasH - mmH * pxPerMm) / 2,
  };
}
