/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 印刷する「キー画像」の一覧と描画。保存されているのは画像の参照だけで、表示の条件は無いので、DICOM の既定の窓で描く。
import { fetchAiOrigin } from "../inference/aiOrigin";
import { stampedCanvasUrl } from "../viewer/aiStamp";
import type { LookupTable } from "../viewer/lutTable";
import { voiLutUnit } from "../viewer/toneCurve";
import { voiLutOf } from "../viewer/voiLut";
import { imageLoader, utilities as csUtils, metaData } from "@cornerstonejs/core";
import { fetchSeries, getReport, listReportsByStudy, type ReportDetail } from "../api";
import { ensureCornerstoneInitialized } from "../viewer/cornerstoneSetup";
import { imageIdForInstance, imageIdForXaFrame, type ViewerMode } from "../viewer/imageId";
import { getModalityCalibration } from "../viewer/pixelCalibration";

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

/** 描いた画像と、その画素の行列の大きさ（画素座標で指定したマスクを塗るのに使う）。 */
export interface DrawnKeyImage extends PrintKeyImage {
  imageId: string;
  columns: number;
  rows: number;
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

/**
 * 白黒画像の画素に窓を当てて RGBA にする。値は `画素 × scale + offset`（窓と同じ単位）。
 * 窓は画面の表示と同じ「中心 ± 幅/2」。値が小数でも扱える（描画ライブラリの CPU 経路は整数の表を引くので、小数の画素が抜ける）。
 */
export function grayscaleRgba(
  pixels: ArrayLike<number>,
  count: number,
  a: { scale: number; offset: number; center: number; width: number; sigmoid?: boolean; invert?: boolean; lut?: LookupTable | null },
): Uint8ClampedArray<ArrayBuffer> {
  const width = a.width > 0 ? a.width : 1;
  const out = new Uint8ClampedArray(count * 4);
  for (let i = 0; i < count; i++) {
    const x = (pixels[i] * a.scale + a.offset - a.center) / width;
    const y = 255 * (a.lut ? voiLutUnit(a.lut, pixels[i] * a.scale + a.offset) : a.sigmoid ? 1 / (1 + Math.exp(-4 * x)) : x + 0.5);
    const g = Math.min(255, Math.max(0, Math.round(y)));
    out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = a.invert ? 255 - g : g;
    out[i * 4 + 3] = 255;
  }
  return out;
}

export async function renderKeyImage(mode: ViewerMode, studyUid: string, item: PrintKeyItem): Promise<DrawnKeyImage> {
  await ensureCornerstoneInitialized();
  const { sopInstanceUid: sop, seriesInstanceUid: series, frameNumber } = item;
  // キー画像のフレームは、ビューアがファイル内のフレーム指定（`frame=`）で表示した画像から登録したもの。
  const imageId = frameNumber == null
    ? imageIdForInstance(mode, sop, studyUid, series)
    : imageIdForXaFrame(mode, sop, frameNumber - 1, studyUid, series);
  const image = await imageLoader.loadAndCacheImage(imageId);
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = keyCanvasSize(image.columns, image.rows, image.rowPixelSpacing, image.columnPixelSpacing);
  if (image.color) {
    // 画面用の描き方（GPU）は 1 画素ほどずれて縁が切れることがあるので、元の画素と一致する CPU の描き方を使う。
    await csUtils.loadImageToCanvas({ canvas, imageId, useCPURendering: true });
  } else {
    // 窓は画面の初期表示と同じく画像のもの（無ければローダーが入れた画素値の範囲）。
    const { scale, offset } = getModalityCalibration(image, imageId, { suv: false });
    // 窓が無く VOI LUT だけがある画像は、画面と同じく表で描く。
    const voi = metaData.get("voiLutModule", imageId) as { windowCenter?: unknown; windowWidth?: unknown } | undefined;
    const lut = voi?.windowCenter === undefined || voi?.windowWidth === undefined ? voiLutOf(imageId) : null;
    const rgba = grayscaleRgba(image.getPixelData(), image.columns * image.rows, {
      lut,
      scale,
      offset,
      center: Number([image.windowCenter].flat()[0]),
      width: Number([image.windowWidth].flat()[0]),
      sigmoid: String(image.voiLUTFunction ?? "").toUpperCase() === "SIGMOID",
      invert: image.invert,
    });
    const native = document.createElement("canvas");
    native.width = image.columns;
    native.height = image.rows;
    native.getContext("2d")!.putImageData(new ImageData(rgba, image.columns, image.rows), 0, 0);
    canvas.getContext("2d")!.drawImage(native, 0, 0, canvas.width, canvas.height);
  }
  // フレーム数は読み込んだファイルのタグ（NumberOfFrames）から。
  const frames = (image as { data?: { intString?: (tag: string) => number | undefined } }).data?.intString?.("x00280008") || 1;
  // AI が生成した画像には帯を入れる。確かめられないときは、入れないまま出さずに失敗させる
  const src = (await fetchAiOrigin(series)).generated ? stampedCanvasUrl(canvas) : canvas.toDataURL("image/png");
  return { src, width: canvas.width, height: canvas.height, frames, imageId, columns: image.columns, rows: image.rows };
}
