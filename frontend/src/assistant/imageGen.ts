/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 生成画像の扱い（画素への注意書きと、派生シリーズに残す来歴）。
import type { AiProvenance } from "../desktopBridge";
import type { ScreenCaptureMeta } from "../viewer2d/screenCaptureSave";
import type { CaptureSource } from "../viewer2d/assistantBridge";

/** 画素に焼く注意書き。どの環境の文字でも読めるように英字にする。 */
export const PIXEL_NOTICE = "AI GENERATED - NOT FOR DIAGNOSIS";
export const GENERATED_SERIES_DESCRIPTION = "AI generated - not for diagnosis";
/** 小さい画像でも注意書きが読める大きさまで広げる（横の画素数）。 */
export const MIN_NOTICE_WIDTH = 384;

/** 生成画像の上に帯を足して注意書きを焼く（元の画素は隠さない）。失敗したら null（注意書きの無い画像は出さない）。 */
export async function annotateGenerated(dataUrl: string): Promise<string | null> {
  const img = new Image();
  img.src = dataUrl;
  await img.decode();
  const w = Math.max(img.naturalWidth, MIN_NOTICE_WIDTH);
  const h = Math.round((img.naturalHeight * w) / img.naturalWidth);
  const measure = document.createElement("canvas").getContext("2d");
  if (!measure) return null;
  const font = (px: number) => `bold ${px}px system-ui, sans-serif`;
  measure.font = font(100);
  const px = Math.max(12, Math.floor((w * 0.94 * 100) / measure.measureText(PIXEL_NOTICE).width / 1.4));
  const band = Math.round(px * 1.8);
  const out = document.createElement("canvas");
  out.width = w;
  out.height = h + band;
  const ctx = out.getContext("2d");
  if (!ctx) return null;
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, w, h + band);
  ctx.drawImage(img, 0, band, w, h);
  ctx.font = font(px);
  ctx.fillStyle = "#ffe500";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(PIXEL_NOTICE, w / 2, band / 2, w * 0.96);
  return out.toDataURL("image/png");
}

/** 派生シリーズ（Secondary Capture）の指定。来歴は DerivationDescription に残す。 */
export function generatedMeta(source: CaptureSource, provenance: AiProvenance | undefined, createdAt: Date, instruction: string): ScreenCaptureMeta {
  const meta: ScreenCaptureMeta = {
    studyInstanceUid: source.studyUid,
    seriesInstanceUid: source.seriesUid,
    seriesDescription: GENERATED_SERIES_DESCRIPTION,
    derivationDescription: [
      "AI generated image. Not for diagnosis.",
      `provider=${provenance?.providerId ?? "unknown"} (${provenance?.endpointHost ?? "unknown"})`,
      `model=${provenance?.model ?? "unknown"}`,
      `created=${createdAt.toISOString()}`,
      `source=${source.sopUid ?? source.seriesUid}${source.frame ? ` frame ${source.frame}` : ""}`,
      `instruction=${instruction}`,
    ]
      .join("; ")
      .slice(0, 1024),
    containsPatientText: false,
  };
  if (source.sopUid && source.sopClassUid) {
    meta.sourceSopClassUid = source.sopClassUid;
    meta.sourceSopInstanceUid = source.sopUid;
    if (source.frame) meta.sourceFrameNumber = source.frame;
  }
  return meta;
}
