/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 印刷する「キー画像」の一覧と描画。保存されているのは画像の参照だけで、表示の条件は無いので、DICOM の既定の窓で描く。
import { imageLoader, utilities as csUtils } from "@cornerstonejs/core";
import { fetchSeries, getReport, listReportsByStudy, type ReportDetail } from "../api";
import { ensureCornerstoneInitialized } from "../viewer/cornerstoneSetup";
import { imageIdForInstance, imageIdForXaFrame, type ViewerMode } from "../viewer/imageId";

export interface PrintKeyItem {
  sopInstanceUid: string;
  seriesInstanceUid: string;
  /** 1 始まり。指定なしは null。 */
  frameNumber: number | null;
  label: string | null;
  annotation: string | null;
  seriesDescription: string | null;
}

export interface PrintKeyImage {
  src: string;
  width: number;
  height: number;
  /** ファイルのフレーム数（単一なら 1）。 */
  frames: number;
}

/**
 * 下書きと確定済みのキー画像を合わせた集合（送信・書き出しと同じ考え方）。SOP とフレームが同じものは 1 回。
 * 並びは下書き、続いて新しい順の確定済みで、それぞれの中は登録の順。
 */
export function collectPrintKeyImages(studyUid: string, reports: readonly ReportDetail[]): Omit<PrintKeyItem, "seriesDescription">[] {
  const draftFirst = (r: ReportDetail) => (r.status === "DRAFT" ? 0 : 1);
  const ordered = reports
    .filter((r) => r.studyInstanceUid === studyUid)
    .sort((a, b) => draftFirst(a) - draftFirst(b) || b.updatedAt.localeCompare(a.updatedAt));
  const seen = new Set<string>();
  const out: Omit<PrintKeyItem, "seriesDescription">[] = [];
  for (const r of ordered) {
    for (const k of [...r.keyImages].sort((a, b) => a.sortOrder - b.sortOrder)) {
      const id = `${k.sopInstanceUid}|${k.frameNumber ?? ""}`;
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({ sopInstanceUid: k.sopInstanceUid, seriesInstanceUid: k.seriesInstanceUid, frameNumber: k.frameNumber, label: k.label, annotation: k.annotation });
    }
  }
  return out;
}

export async function loadPrintKeyImages(studyUid: string): Promise<PrintKeyItem[]> {
  const summaries = await listReportsByStudy(studyUid);
  const details = await Promise.all(summaries.map((s) => getReport(s.id)));
  const items = collectPrintKeyImages(studyUid, details);
  if (items.length === 0) return [];
  // シリーズ説明は見出しの添え物なので、取れなくても印刷はできる。
  const series = await fetchSeries(studyUid).catch(() => []);
  const description = new Map(series.map((s) => [s.seriesInstanceUid, s.seriesDescription]));
  return items.map((i) => ({ ...i, seriesDescription: description.get(i.seriesInstanceUid) ?? null }));
}

/** 元の行列の大きさ。画素の縦横の間隔が違うときは、情報を減らさない側に伸ばして形を保つ。 */
export function keyCanvasSize(columns: number, rows: number, rowSpacing?: number, columnSpacing?: number): [number, number] {
  const ratio = rowSpacing && columnSpacing && rowSpacing > 0 && columnSpacing > 0 ? rowSpacing / columnSpacing : 1;
  if (Math.abs(ratio - 1) < 0.005) return [columns, rows];
  return ratio > 1 ? [columns, Math.round(rows * ratio)] : [Math.round(columns / ratio), rows];
}

export async function renderKeyImage(mode: ViewerMode, studyUid: string, item: PrintKeyItem): Promise<PrintKeyImage> {
  await ensureCornerstoneInitialized();
  const { sopInstanceUid: sop, seriesInstanceUid: series, frameNumber } = item;
  // キー画像のフレームは、ビューアがファイル内のフレーム指定（`frame=`）で表示した画像から登録したもの。
  const imageId = frameNumber == null
    ? imageIdForInstance(mode, sop, studyUid, series)
    : imageIdForXaFrame(mode, sop, frameNumber - 1, studyUid, series);
  const image = await imageLoader.loadAndCacheImage(imageId);
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = keyCanvasSize(image.columns, image.rows, image.rowPixelSpacing, image.columnPixelSpacing);
  // 画面用の描き方（GPU）は 1 画素ほどずれて縁が切れることがあるので、元の画素と一致する CPU の描き方を使う。
  await csUtils.loadImageToCanvas({ canvas, imageId, useCPURendering: true });
  // フレーム数は読み込んだファイルのタグ（NumberOfFrames）から。
  const frames = (image as { data?: { intString?: (tag: string) => number | undefined } }).data?.intString?.("x00280008") || 1;
  return { src: canvas.toDataURL("image/png"), width: canvas.width, height: canvas.height, frames };
}
