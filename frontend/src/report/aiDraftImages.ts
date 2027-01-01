/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// AI の下書きで送る画像。キー画像を描いて、匿名化の焼き込みマスクを塗る。画面に出すのも送るのも同じ 1 枚。
import { fetchAnonMasks, type ReportKeyImageInput } from "../api";
import { renderKeyImage } from "../print/printKeyImages";
import { frameOfImageId, type ViewerMode } from "../viewer/imageId";
import { burnedInOf } from "../viewer/shownSources";
import { paintPolygons, polygonsFor, type MaskStatus } from "../viewer2d/burnMaskPaint";

/** 送信の 1 枚の上限（base64 の文字数）。desktop/aiGateway.js の MAX_IMAGE_BYTES と合計の上限に合わせる。 */
export const MAX_IMAGE_CHARS = 8 * 1024 * 1024;
export const MAX_TOTAL_CHARS = 18 * 1024 * 1024;

export interface DraftImage {
  key: ReportKeyImageInput;
  /** data URL（PNG）。 */
  src: string;
  mask: MaskStatus;
  burnedIn: boolean;
  /** 焼き込みの有無を確かめられなかった。 */
  burnedInUnknown?: boolean;
}

export async function renderDraftImage(mode: ViewerMode, studyUid: string, key: ReportKeyImageInput): Promise<DraftImage> {
  const drawn = await renderKeyImage(mode, studyUid, { ...key, frameNumber: key.frameNumber ?? null, label: key.label ?? null, annotation: key.annotation ?? null, seriesDescription: null });
  const burned = await burnedInOf(drawn.imageId);
  let mask: MaskStatus = "not-applied";
  let src = drawn.src;
  try {
    const found = (await fetchAnonMasks([key.seriesInstanceUid])).find((m) => m.seriesUid === key.seriesInstanceUid);
    const polygons = found ? polygonsFor(found, key.sopInstanceUid, frameOfImageId(drawn.imageId) ?? 0) : [];
    if (polygons && polygons.length === 0) mask = "none";
    else if (polygons) {
      const painted = await paintPolygons(src, polygons, (x, y) => [(x * drawn.width) / drawn.columns, (y * drawn.height) / drawn.rows]);
      if (painted) {
        src = painted;
        mask = "masked";
      }
    }
  } catch (err) {
    console.warn("[report] burn-in mask not applied:", err);
  }
  return { key, src, mask, burnedIn: burned === true, burnedInUnknown: burned === "unknown" };
}

export const base64Of = (dataUrl: string) => dataUrl.slice(dataUrl.indexOf(",") + 1);

/** 上限を超える画像は、面積を上限との比だけ縮める（根拠の枠は画像に対する割合なので、縮めても位置は変わらない）。 */
export async function fitImage(src: string, limit: number): Promise<string> {
  let url = src;
  while (base64Of(url).length > limit) {
    const img = new Image();
    img.src = url;
    await img.decode();
    const k = Math.min(0.9, Math.sqrt(limit / base64Of(url).length));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.floor(img.naturalWidth * k));
    canvas.height = Math.max(1, Math.floor(img.naturalHeight * k));
    canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
    url = canvas.toDataURL("image/png");
  }
  return url;
}
