/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 画像の書き出し（PNG・JPEG・TIFF）の規則と符号化。DOM を使うのは `domRasterCodec` だけ（試験では偽物に差し替える）。
// 校正値は `pixelCalibration` 経由で読んだものだけを受け取る（ここでは slope / intercept を掛けない）。
import { stampRaster } from "./aiStamp";
import { encodeFloat32Tiff } from "./tiffFloat32";
import { encode8bitTiff } from "./tiffEncode";
import type { CaptureOptions } from "./screenCaptureCompose";
import { autoWindow } from "./xaFrameExport";
import { applyWindow } from "./windowBake";
import type { ToneRender } from "./toneCurve";

export type ExportContent = "screen" | "pixels" | "values";
export type ExportFormat = "png" | "jpeg" | "tiff" | "dicom";
/** DICOM の表示状態の持たせ方。tags は WC/WW などのタグに記録、keep は元のファイルをそのまま。 */
export type DicomDisplay = "tags" | "keep";
/** DICOM 自体を選べない理由（合成表示・動画・仮想タイル・web・読めない）。 */
export type DicomBlock = "synthetic" | "video" | "virtual" | "web" | "unreadable";
/** 「タグに記録」だけを選べない理由（SUV 校正済み PET・カラー・窓が未取得か幅が 0 以下）。元のまま（keep）は選べる。 */
export type DicomTagsBlock = "suv" | "color" | "window";

/** 元の格子を持たない合成表示の imageId（実画像は wadouri:）。 */
export const isSyntheticImageId = (id: string): boolean => /^graphy-/.test(id);

/** 窓が記録できる値か（有限で幅が正）。 */
export const isUsableWindow = (w: { windowCenter: number; windowWidth: number } | null | undefined): boolean =>
  !!w && Number.isFinite(w.windowCenter) && Number.isFinite(w.windowWidth) && w.windowWidth > 0;
/** 選べない理由。`overlay` は重ね合わせ中、`synthetic` は元の格子を持たない合成表示、`color` はカラー画像。 */
export type ExportBlock = "overlay" | "synthetic" | "color" | "unreadable";

export interface ExportSelection {
  content: ExportContent;
  format: ExportFormat;
  /** JPEG の品質（1〜100）。 */
  quality: number;
  /** 原寸のときの整数倍（1〜4、最近傍）。 */
  scale: number;
  include: CaptureOptions;
  /** 選択中の ROI で切り出す（画面のままのときだけ）。 */
  crop: boolean;
  /** 形式が DICOM のときの表示状態の持たせ方。 */
  dicomDisplay: DicomDisplay;
}

export const JPEG_QUALITY_DEFAULT = 90;
export const MAX_SCALE = 4;

/** 四隅の文字は既定オフ（画素に患者情報が残るため）。 */
export const DEFAULT_SELECTION: ExportSelection = {
  content: "screen",
  format: "png",
  quality: JPEG_QUALITY_DEFAULT,
  scale: 1,
  include: { roi: true, text: false, orient: true, colorbar: false },
  crop: false,
  dicomDisplay: "tags",
};

export interface ExportCaps {
  /** 画面にあるその種類の要素（無い種類は選べない）。 */
  available: CaptureOptions;
  pixelsBlocked: ExportBlock | null;
  valuesBlocked: ExportBlock | null;
  /** 選択中の ROI が画面にあり、切り出せる。 */
  cropAvailable: boolean;
  /** DICOM を選べない理由（無ければ選べる）。 */
  dicomBlocked?: DicomBlock | null;
  /** 「タグに記録」を選べない理由（無ければ選べる）。 */
  dicomTagsBlocked?: DicomTagsBlock | null;
}

export interface ResolvedSelection {
  selection: ExportSelection;
  /** true の項目は選べない。 */
  disabled: {
    content: Record<ExportContent, ExportBlock | null>;
    format: Record<ExportFormat, boolean>;
    quality: boolean;
    scale: boolean;
    include: Record<keyof CaptureOptions, boolean>;
    crop: boolean;
    dicomDisplay: Record<DicomDisplay, boolean>;
  };
  /** 形式が DICOM のとき true（内容・含める要素・倍率・品質・切り出しは使わない）。 */
  dicom: boolean;
  dicomBlock: DicomBlock | null;
  dicomTagsBlock: DicomTagsBlock | null;
}

const NONE: CaptureOptions = { roi: false, text: false, orient: false, colorbar: false };

/**
 * 選択を、選べる組み合わせに直し、選べない項目を示す。
 * - 数値のまま: 形式は float32 TIFF だけ・倍率 ×1・重ねる要素と切り出しは無し
 * - 原寸: 重ねる要素と切り出しは無し（画像の格子に写せない）。倍率は整数倍
 * - 画面のまま: 倍率は無し（画面の大きさ）。画面に無い要素は選べない
 */
export function resolveSelection(sel: ExportSelection, caps: ExportCaps): ResolvedSelection {
  const block: Record<ExportContent, ExportBlock | null> = { screen: null, pixels: caps.pixelsBlocked, values: caps.valuesBlocked };
  const content: ExportContent = block[sel.content] ? "screen" : sel.content;
  const quality = Math.min(100, Math.max(1, Math.round(Number.isFinite(sel.quality) ? sel.quality : JPEG_QUALITY_DEFAULT)));
  const dicomBlock = caps.dicomBlocked ?? null;
  const dicomTagsBlock = caps.dicomTagsBlocked ?? null;
  const isDicom = sel.format === "dicom" && !dicomBlock;
  const dicomDisplay: DicomDisplay = sel.dicomDisplay === "keep" || dicomTagsBlock ? "keep" : "tags";
  let format: ExportFormat = sel.format === "dicom" && dicomBlock ? "png" : sel.format;
  let scale = Math.min(MAX_SCALE, Math.max(1, Math.round(Number.isFinite(sel.scale) ? sel.scale : 1)));
  let include = { ...sel.include };
  let crop = sel.crop;

  if (isDicom) {
    // 内容・含める要素・倍率・品質・切り出しは使わない（画面のままの画像を、確認用のプレビューに使う）。
    return {
      selection: { content: "screen", format: "dicom", quality, scale: 1, include: NONE, crop: false, dicomDisplay },
      disabled: {
        content: { screen: null, pixels: caps.pixelsBlocked, values: caps.valuesBlocked },
        format: { png: false, jpeg: false, tiff: false, dicom: false },
        quality: true, scale: true, include: { roi: true, text: true, orient: true, colorbar: true }, crop: true,
        dicomDisplay: { tags: !!dicomTagsBlock, keep: false },
      },
      dicom: true, dicomBlock, dicomTagsBlock,
    };
  }
  if (content === "values") {
    format = "tiff";
    scale = 1;
    include = NONE;
    crop = false;
  } else if (content === "pixels") {
    include = NONE;
    crop = false;
  } else {
    scale = 1;
    include = {
      roi: include.roi && caps.available.roi,
      text: include.text && caps.available.text,
      orient: include.orient && caps.available.orient,
      colorbar: include.colorbar && caps.available.colorbar,
    };
    crop = crop && caps.cropAvailable;
  }
  const screen = content === "screen";
  return {
    selection: { content, format, quality, scale, include, crop, dicomDisplay },
    dicom: false, dicomBlock, dicomTagsBlock,
    disabled: {
      content: block,
      format: { png: content === "values", jpeg: content === "values", tiff: false, dicom: !!dicomBlock },
      dicomDisplay: { tags: !!dicomTagsBlock, keep: false },
      quality: format !== "jpeg",
      scale: content !== "pixels",
      include: {
        roi: !screen || !caps.available.roi,
        text: !screen || !caps.available.text,
        orient: !screen || !caps.available.orient,
        colorbar: !screen || !caps.available.colorbar,
      },
      crop: !screen || !caps.cropAvailable,
    },
  };
}

const EXT: Record<ExportFormat, string> = { png: "png", jpeg: "jpg", tiff: "tif", dicom: "dcm" };
const MIME: Record<ExportFormat, string> = { png: "image/png", jpeg: "image/jpeg", tiff: "image/tiff", dicom: "application/dicom" };
export const exportExtension = (f: ExportFormat) => EXT[f];
export const exportMime = (f: ExportFormat) => MIME[f];

/**
 * 既定のファイル名 `GRAPHY_<Modality>_S<SeriesNumber>_I<InstanceNumber 4 桁>.<拡張子>`。
 * 欠けた項目は省く。患者名・ID・日付は入れない（引数にも取らない）。
 */
export function exportFileName(a: {
  modality?: string | null;
  seriesNumber?: number | null;
  instanceNumber?: number | null;
  format: ExportFormat;
}): string {
  const parts = ["GRAPHY"];
  const mod = (a.modality ?? "").replace(/[^A-Za-z0-9]/g, "").slice(0, 8);
  if (mod) parts.push(mod);
  if (a.seriesNumber != null && Number.isInteger(a.seriesNumber) && a.seriesNumber >= 0) parts.push(`S${a.seriesNumber}`);
  if (a.instanceNumber != null && Number.isInteger(a.instanceNumber) && a.instanceNumber >= 0) parts.push(`I${String(a.instanceNumber).padStart(4, "0")}`);
  return `${parts.join("_")}.${EXT[a.format]}`;
}

/** 検査種別が断層で、縦横の実寸が同じときだけ画素間隔を書いてよい（`screenCapturePixelSpacing` と同じ規則）。 */
const SPACING_MODALITIES = new Set(["CT", "MR", "PT", "NM"]);
export function nativePixelSpacing(modality: string | null | undefined, row: number | undefined, col: number | undefined): [number, number] | null {
  if (!modality || !SPACING_MODALITIES.has(modality.toUpperCase())) return null;
  if (row === undefined || col === undefined || !Number.isFinite(row) || !Number.isFinite(col) || !(row > 0) || !(col > 0)) return null;
  if (Math.abs(row - col) / Math.max(row, col) > 0.001) return null;
  return [row, col];
}

/**
 * 表示の窓（`getViewState`・voiRange の空間）を、書き出す画素（`readModalitySlice`）の単位へ合わせる。
 * SUV 校正したシリーズは画素が SUV になるので、窓にも同じ係数を掛ける（掛けないと真っ黒になる）。
 */
export const windowInPixelUnit = (w: { center: number; width: number }, suvScale: number | undefined): { center: number; width: number } =>
  suvScale ? { center: w.center * suvScale, width: w.width * suvScale } : w;

/** 原寸の元になる画素。グレーは校正済みの値（`readModalitySlice`）、カラーは RGB のまま。 */
export type PixelSource =
  | {
      kind: "gray";
      values: Float32Array;
      width: number;
      height: number;
      unit: string;
      /** 表示中の W/L。無ければ自動（両端 1/256 を外した範囲）。 */
      window: { center: number; width: number } | null;
      invert: boolean;
      /** SIGMOID・VOI LUT で表示中ならその階調。 */
      tone?: ToneRender | null;
      lut: { r: ArrayLike<number>; g: ArrayLike<number>; b: ArrayLike<number> } | null;
      pixelSpacing: [number, number] | null;
    }
  | { kind: "rgb"; rgb: Uint8Array; width: number; height: number; pixelSpacing: [number, number] | null };

export interface Raster {
  data: Uint8Array;
  width: number;
  height: number;
  channels: 1 | 3;
}

/** 整数倍（最近傍）。補間しないので画素の値は増えない。 */
export function scaleNearest(r: Raster, n: number): Raster {
  if (n <= 1) return r;
  const { width: w, height: h, channels: c } = r;
  const W = w * n;
  const out = new Uint8Array(W * h * n * c);
  for (let y = 0; y < h * n; y++) {
    const sy = Math.floor(y / n);
    for (let x = 0; x < W; x++) {
      const si = (sy * w + Math.floor(x / n)) * c;
      const di = (y * W + x) * c;
      for (let k = 0; k < c; k++) out[di + k] = r.data[si + k];
    }
  }
  return { data: out, width: W, height: h * n, channels: c };
}

/** 画像の格子のまま 8bit にする（W/L・反転・LUT を焼き込む。倍率は別）。 */
export function bakePixels(src: PixelSource): Raster {
  if (src.kind === "rgb") return { data: src.rgb, width: src.width, height: src.height, channels: 3 };
  const w = src.window ? { windowCenter: src.window.center, windowWidth: src.window.width } : autoWindow(src.values);
  const gray = applyWindow(src.values, { ...w, invert: src.invert, tone: src.tone });
  if (!src.lut) return { data: new Uint8Array(gray.buffer, gray.byteOffset, gray.length), width: src.width, height: src.height, channels: 1 };
  const rgb = new Uint8Array(gray.length * 3);
  for (let i = 0; i < gray.length; i++) {
    const g = gray[i];
    rgb[i * 3] = src.lut.r[g];
    rgb[i * 3 + 1] = src.lut.g[g];
    rgb[i * 3 + 2] = src.lut.b[g];
  }
  return { data: rgb, width: src.width, height: src.height, channels: 3 };
}

/** 画面の見えを画素にする部分（canvas を使う）。 */
export interface RasterCodec {
  encodeRaster(r: Raster, mime: "image/png" | "image/jpeg", quality01: number): Promise<Uint8Array>;
  /** 画像（dataURL）を JPEG にする。 */
  dataUrlToJpeg(url: string, quality01: number): Promise<Uint8Array>;
  /** 画像（dataURL）を RGB の生の画素にする。 */
  dataUrlToRgb(url: string): Promise<Raster>;
}

export function dataUrlToBytes(url: string): Uint8Array {
  const i = url.indexOf(",");
  const bin = atob(url.slice(i + 1));
  const out = new Uint8Array(bin.length);
  for (let k = 0; k < bin.length; k++) out[k] = bin.charCodeAt(k);
  return out;
}

export function bytesToDataUrl(bytes: Uint8Array, mime: string): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${mime};base64,${btoa(s)}`;
}

export const domRasterCodec: RasterCodec = {
  async encodeRaster(r, mime, q) {
    const c = document.createElement("canvas");
    c.width = r.width;
    c.height = r.height;
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("canvas");
    const img = ctx.createImageData(r.width, r.height);
    for (let i = 0, p = 0; i < r.width * r.height; i++, p += 4) {
      if (r.channels === 1) { img.data[p] = img.data[p + 1] = img.data[p + 2] = r.data[i]; }
      else { img.data[p] = r.data[i * 3]; img.data[p + 1] = r.data[i * 3 + 1]; img.data[p + 2] = r.data[i * 3 + 2]; }
      img.data[p + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    const blob = await new Promise<Blob | null>((res) => c.toBlob(res, mime, q));
    if (!blob) throw new Error("encode");
    return new Uint8Array(await blob.arrayBuffer());
  },
  async dataUrlToJpeg(url, q) {
    const { canvas } = await drawDataUrl(url, true);
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/jpeg", q));
    if (!blob) throw new Error("encode");
    return new Uint8Array(await blob.arrayBuffer());
  },
  async dataUrlToRgb(url) {
    const { canvas, ctx } = await drawDataUrl(url, false);
    const d = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const out = new Uint8Array(canvas.width * canvas.height * 3);
    for (let i = 0, p = 0; i < canvas.width * canvas.height; i++, p += 4) {
      out[i * 3] = d[p]; out[i * 3 + 1] = d[p + 1]; out[i * 3 + 2] = d[p + 2];
    }
    return { data: out, width: canvas.width, height: canvas.height, channels: 3 };
  },
};

/** JPEG は透過を持てないので、黒の上に描く。 */
async function drawDataUrl(url: string, blackBackground: boolean) {
  const img = new Image();
  img.src = url;
  await img.decode();
  const canvas = document.createElement("canvas");
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas");
  if (blackBackground) { ctx.fillStyle = "#000"; ctx.fillRect(0, 0, canvas.width, canvas.height); }
  ctx.drawImage(img, 0, 0);
  return { canvas, ctx };
}

export interface ExportInputs {
  selection: ExportSelection;
  /** 画面のまま: 選択どおりに作った（切り出し済みの）PNG の dataURL。 */
  screenUrl: string | null;
  screenPixelSpacing: [number, number] | null;
  /** 原寸・数値のまま: 読んだ画素。 */
  source: PixelSource | null;
  /** AI が生成した画像。原寸の画像に帯を入れる（画面のままは撮った時点で入っている。数値のままは画素を変えない）。 */
  aiStamp?: boolean;
}

/** 書き出すバイト列を作る。作れない組み合わせは例外（呼び出し側が先に `resolveSelection` を通す）。 */
export async function buildExportBytes(inp: ExportInputs, codec: RasterCodec = domRasterCodec): Promise<{ bytes: Uint8Array; mime: string }> {
  const { selection: s } = inp;
  if (s.format === "dicom") throw new Error("dicom is written by the backend (view-dicom)");
  const mime = MIME[s.format];
  const q = s.quality / 100;
  if (s.content === "screen") {
    if (!inp.screenUrl) throw new Error("no image");
    if (s.format === "png") return { bytes: dataUrlToBytes(inp.screenUrl), mime };
    if (s.format === "jpeg") return { bytes: await codec.dataUrlToJpeg(inp.screenUrl, q), mime };
    const r = await codec.dataUrlToRgb(inp.screenUrl);
    return { bytes: encode8bitTiff({ ...r, pixelSpacing: inp.screenPixelSpacing }), mime };
  }
  const src = inp.source;
  if (!src) throw new Error("no source");
  if (s.content === "values") {
    if (src.kind !== "gray") throw new Error("values need a calibrated gray image");
    return { bytes: encodeFloat32Tiff(src.values, src.width, src.height), mime };
  }
  const scaled = scaleNearest(bakePixels(src), s.scale);
  const r = inp.aiStamp ? stampRaster(scaled) : scaled;
  if (s.format === "tiff") {
    const sp = src.pixelSpacing ? ([src.pixelSpacing[0] / s.scale, src.pixelSpacing[1] / s.scale] as [number, number]) : null;
    return { bytes: encode8bitTiff({ ...r, pixelSpacing: sp }), mime };
  }
  return { bytes: await codec.encodeRaster(r, s.format === "png" ? "image/png" : "image/jpeg", q), mime };
}
