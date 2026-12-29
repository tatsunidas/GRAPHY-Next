/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 別の窓（MPR）が塗り ROI を保存したことの知らせ。受けた 2D ビューアは、表示中のシリーズへ読み戻す。 */

const CHANNEL = "graphy-mask-saved";

export interface MaskSaved {
  patientKey: string;
  seriesUid: string;
}

export function announceMaskSaved(m: MaskSaved): void {
  if (typeof BroadcastChannel === "undefined") return;
  const bc = new BroadcastChannel(CHANNEL);
  bc.postMessage(m);
  bc.close();
}

export function onMaskSaved(handler: (m: MaskSaved) => void): () => void {
  if (typeof BroadcastChannel === "undefined") return () => {};
  const bc = new BroadcastChannel(CHANNEL);
  bc.onmessage = (e: MessageEvent<MaskSaved>) => handler(e.data);
  return () => bc.close();
}
