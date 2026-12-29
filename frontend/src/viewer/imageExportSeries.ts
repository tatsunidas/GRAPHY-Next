/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// シリーズ全体の一括書き出し（原寸 8bit・数値）。1 枚ずつ読んで・符号化して・sink に渡す。
// - W/L・反転・LUT は開始時に 1 度だけ決めて全枚で固定する（枚ごとの自動 W/L は砂嵐になる）。
// - 1 枚でも失敗したら、または中止されたら、sink.abort() で書いた分を全部消す（欠けた出力を渡さない）。
// DOM は使わない（符号化の codec と読み出しは引数で受ける。試験では偽物に差し替える）。
import type { ToneRender } from "./toneCurve";
import {
  buildExportBytes, domRasterCodec, exportFileName, type DicomBlock, type ExportBlock, type ExportContent, type ExportFormat, type ExportSelection,
  type PixelSource, type RasterCodec,
} from "./imageExport";
import { autoWindow } from "./xaFrameExport";
import { buildStoredZip, type ZipEntry } from "./zipStore";
import { yieldEvery } from "./uiYield";

/** 1 枚分（校正済み）。 */
export interface SeriesSlice {
  values: Float32Array;
  width: number;
  height: number;
  unit: string;
  pixelSpacing: [number, number] | null;
}

export interface SeriesSink {
  write(name: string, bytes: Uint8Array): Promise<void>;
  commit(): Promise<void>;
  abort(): Promise<void>;
}

export interface SeriesExportArgs {
  ids: readonly string[];
  /** ids と同じ長さ。無い・欠けた枚があれば、名前は全体を通し番号にする。 */
  instanceNumbers?: readonly (number | null | undefined)[];
  content: "pixels" | "values";
  format: ExportFormat;
  quality: number;
  scale: number;
  /** 表示中の W/L・反転。W/L が無ければ（null）最初の 1 枚から 1 度だけ決める。 */
  window: { windowCenter: number; windowWidth: number; invert: boolean } | null;
  /** 画像ごとの階調（SIGMOID・VOI LUT）。VOI LUT は画像ごとに表が違いうる。無ければ線形。 */
  toneOf?: (id: string) => ToneRender | null;
  lut: { r: ArrayLike<number>; g: ArrayLike<number>; b: ArrayLike<number> } | null;
  meta: { modality?: string | null; seriesNumber?: number | null };
  readSlice: (id: string, index: number) => Promise<SeriesSlice | null>;
  isCancelled: () => boolean;
  onProgress?: (done: number, total: number) => void;
  sink: SeriesSink;
  codec?: RasterCodec;
  /** AI が生成した画像（{@link ExportInputs.aiStamp}）。 */
  aiStamp?: boolean;
  /** 1 枚分の画素を符号化の前に加工する（動画の向き・切り出し）。省略時は読んだまま。 */
  transform?: (slice: SeriesSlice, index: number) => SeriesSlice;
  /** ファイル名の上書き（ids と同じ長さ）。省略時は {@link seriesFileNames}。 */
  names?: readonly string[];
}

/** done: 1 枚目の大きさと、全枚に画素間隔を書いたか（TIFF のときだけ書ける）。 */
export type SeriesExportResult = { status: "done"; written: number; width: number; height: number; pixelSpacingWritten: boolean } | { status: "cancelled" };

export class SeriesExportError extends Error {
  constructor(message: string, readonly index: number | null) { super(message); this.name = "SeriesExportError"; }
}

const validInstance = (n: number | null | undefined): n is number => n != null && Number.isInteger(n) && n >= 0;

/**
 * 全枚の名前。InstanceNumber が全枚にあり重複しないときはそれを使い、そうでなければ全体を通し番号 0001〜 にする
 * （一部だけ混ぜると並びと番号が食い違う）。
 */
export function seriesFileNames(a: {
  count: number;
  instanceNumbers?: readonly (number | null | undefined)[];
  meta: { modality?: string | null; seriesNumber?: number | null };
  format: ExportFormat;
}): string[] {
  const nums = a.instanceNumbers;
  const useInstance = !!nums && nums.length === a.count && nums.every(validInstance) && new Set(nums).size === a.count;
  return Array.from({ length: a.count }, (_, i) =>
    exportFileName({ ...a.meta, instanceNumber: useInstance ? (nums![i] as number) : i + 1, format: a.format }));
}

/** 出力フォルダの名前（既定のファイル名から枚の番号と拡張子を除いた形）。 */
export function seriesFolderName(meta: { modality?: string | null; seriesNumber?: number | null }): string {
  return exportFileName({ ...meta, format: "png" }).replace(/\.png$/, "");
}

export async function runSeriesExport(a: SeriesExportArgs): Promise<SeriesExportResult> {
  const total = a.ids.length;
  const codec = a.codec ?? domRasterCodec;
  // 数値のままは float32 TIFF だけ（呼び出し側の format に依らない）。名前の拡張子もこれに揃える。
  const format: ExportFormat = a.content === "values" ? "tiff" : a.format;
  const names = a.names && a.names.length === total ? a.names : seriesFileNames({ count: total, instanceNumbers: a.instanceNumbers, meta: a.meta, format });
  const selection: ExportSelection = {
    content: a.content, format, quality: a.quality,
    scale: a.content === "values" ? 1 : a.scale,
    include: { roi: false, text: false, orient: false, colorbar: false }, crop: false, dicomDisplay: "keep",
  };
  const safeAbort = async () => { try { await a.sink.abort(); } catch { /* 消せなかった分は呼び出し側が出力先の表示で伝える */ } };

  let win: { center: number; width: number } | null = a.window ? { center: a.window.windowCenter, width: a.window.windowWidth } : null;
  let done = 0;
  let first: { width: number; height: number } | null = null;
  let allSpaced = true;
  a.onProgress?.(0, total);
  try {
    for (let i = 0; i < total; i++) {
      if (a.isCancelled()) { await safeAbort(); return { status: "cancelled" }; }
      await yieldEvery(i);
      const read = await a.readSlice(a.ids[i], i);
      if (!read) throw new SeriesExportError(`unreadable image ${i + 1}/${total}`, i);
      const slice = a.transform ? a.transform(read, i) : read;
      if (win === null) {
        const w = autoWindow(slice.values);
        win = { center: w.windowCenter, width: w.windowWidth };
      }
      first ??= { width: slice.width * selection.scale, height: slice.height * selection.scale };
      if (!slice.pixelSpacing || !slice.pixelSpacing.every((v) => Number.isFinite(v) && v > 0)) allSpaced = false;
      const source: PixelSource = {
        kind: "gray", values: slice.values, width: slice.width, height: slice.height, unit: slice.unit,
        window: win, invert: a.window?.invert ?? false, lut: a.lut, tone: a.toneOf ? a.toneOf(a.ids[i]) : null, pixelSpacing: slice.pixelSpacing,
      };
      const { bytes } = await buildExportBytes({ selection, screenUrl: null, screenPixelSpacing: null, source, aiStamp: a.aiStamp }, codec);
      if (a.isCancelled()) { await safeAbort(); return { status: "cancelled" }; }
      await a.sink.write(names[i], bytes);
      done++;
      a.onProgress?.(done, total);
    }
    await a.sink.commit();
    return {
      status: "done", written: done, width: first?.width ?? 0, height: first?.height ?? 0,
      pixelSpacingWritten: format === "tiff" && a.content === "pixels" && done > 0 && allSpaced,
    };
  } catch (e) {
    await safeAbort();
    if (e instanceof SeriesExportError) throw e;
    throw new SeriesExportError(e instanceof Error ? e.message : String(e), done);
  }
}

// ── 保存先 ──────────────────────────────────────────────

type FolderBridge = {
  exportFolderWrite?: (p: { token: string; name: string; bytes: Uint8Array }) => Promise<{ ok: true } | { ok: false; reason: string }>;
  exportFolderEnd?: (p: { token: string; action: "commit" | "abort" }) => Promise<{ ok: boolean; written: number; removed: number }>;
};

/** desktop: begin 済みのトークンのフォルダへ 1 枚ずつ書く。 */
export function createFolderSink(bridge: FolderBridge, token: string): SeriesSink {
  let ended = false;
  const end = async (action: "commit" | "abort") => {
    if (ended) return;
    ended = true;
    const r = await bridge.exportFolderEnd?.({ token, action });
    if (!r || !r.ok) throw new Error(`export-folder-${action}`);
  };
  return {
    async write(name, bytes) {
      const r = await bridge.exportFolderWrite?.({ token, name, bytes });
      if (!r) throw new Error("export-folder-unavailable");
      if (!r.ok) throw new Error(`export-folder-write: ${r.reason}`);
    },
    commit: () => end("commit"),
    abort: () => end("abort"),
  };
}

/** imageId の並びから SOP を重複なく（先に出た順に）取る。XA の多フレームは同じ SOP が並ぶので 1 件になる。`missing` は SOP を取れなかった imageId の数。 */
export function uniqueSopIds(ids: readonly string[], sopOf: (id: string) => string | null): { sops: string[]; missing: number } {
  const seen = new Set<string>();
  const sops: string[] = [];
  let missing = 0;
  for (const id of ids) {
    const sop = sopOf(id);
    if (!sop) { missing++; continue; }
    if (!seen.has(sop)) { seen.add(sop); sops.push(sop); }
  }
  return { sops, missing };
}

export interface DicomSeriesExportArgs {
  /** 重複のない SOP（{@link uniqueSopIds}）。 */
  sops: readonly string[];
  /** sops と同じ長さ。 */
  instanceNumbers?: readonly (number | null | undefined)[];
  /** 開始時に 1 度だけ決めた表示状態（null＝元のまま）。全枚で同じ値を渡す。 */
  display: { windowCenter: number; windowWidth: number; invert: boolean } | null;
  meta: { modality?: string | null; seriesNumber?: number | null };
  fetchDicom: (sop: string, display: DicomSeriesExportArgs["display"]) => Promise<Uint8Array>;
  isCancelled: () => boolean;
  onProgress?: (done: number, total: number) => void;
  sink: SeriesSink;
}

/** DICOM を 1 件ずつ backend から取り、sink に渡す。失敗・中止は段 2 と同じく sink.abort() で全部消す。 */
export async function runDicomSeriesExport(a: DicomSeriesExportArgs): Promise<{ status: "done"; written: number } | { status: "cancelled" }> {
  const total = a.sops.length;
  const names = seriesFileNames({ count: total, instanceNumbers: a.instanceNumbers, meta: a.meta, format: "dicom" });
  const safeAbort = async () => { try { await a.sink.abort(); } catch { /* 消せなかった分は呼び出し側が出力先の表示で伝える */ } };
  let done = 0;
  a.onProgress?.(0, total);
  try {
    for (let i = 0; i < total; i++) {
      if (a.isCancelled()) { await safeAbort(); return { status: "cancelled" }; }
      await yieldEvery(i);
      const bytes = await a.fetchDicom(a.sops[i], a.display);
      if (a.isCancelled()) { await safeAbort(); return { status: "cancelled" }; }
      await a.sink.write(names[i], bytes);
      done++;
      a.onProgress?.(done, total);
    }
    await a.sink.commit();
    return { status: "done", written: done };
  } catch (e) {
    await safeAbort();
    if (e instanceof SeriesExportError) throw e;
    throw new SeriesExportError(e instanceof Error ? e.message : String(e), done);
  }
}

/** web の ZIP（4GB・65,535 件・1GiB の上限）。 */
export const ZIP_MAX_ENTRIES = 65_535;
export const ZIP_MAX_BYTES = 0xffff_ffff;
export const WEB_SERIES_MAX_BYTES = 1024 ** 3;

export type SeriesBlockReason = "count" | "size";

/**
 * 書き出し前の見積もり（1 枚の大きさの上限 × 枚数）。圧縮の効きは当てにしない（PNG・JPEG も無圧縮の大きさで数える＝多めに見る）。
 * 上限ちょうどは通す。超えるなら、始める前に拒否する。
 */
export function estimateSeriesExport(a: { count: number; width: number; height: number; content: "pixels" | "values"; scale: number; color?: boolean }):
  { bytesPerImage: number; total: number; blocked: SeriesBlockReason | null } {
  const scale = a.content === "values" ? 1 : Math.max(1, a.scale);
  const bytesPerImage = a.content === "values"
    ? a.width * a.height * 4
    : a.width * scale * a.height * scale * (a.color ? 3 : 1);
  const total = bytesPerImage * a.count;
  const blocked: SeriesBlockReason | null = a.count > ZIP_MAX_ENTRIES ? "count"
    : total > Math.min(WEB_SERIES_MAX_BYTES, ZIP_MAX_BYTES) ? "size" : null;
  return { bytesPerImage, total, blocked };
}

/** web: ZIP に積み、commit で 1 回だけ渡す（ダウンロード）。実際の大きさが上限を超えたら write で失敗する。 */
export function createZipSink(download: (zip: Uint8Array) => void): SeriesSink {
  let entries: ZipEntry[] = [];
  let bytes = 0;
  let closed = false;
  return {
    async write(name, data) {
      if (closed) throw new Error("zip-closed");
      if (entries.length + 1 > ZIP_MAX_ENTRIES) throw new Error("zip-too-many");
      if (bytes + data.length > Math.min(WEB_SERIES_MAX_BYTES, ZIP_MAX_BYTES)) throw new Error("zip-too-large");
      entries.push({ name, data });
      bytes += data.length;
    },
    async commit() {
      if (closed) return;
      closed = true;
      const zip = buildStoredZip(entries);
      entries = [];
      download(zip);
    },
    async abort() {
      closed = true;
      entries = [];
      bytes = 0;
    },
  };
}

export type SeriesRange = "current" | "series";
export interface SeriesCaps {
  count: number;
  /** 合成表示・カラーなど、元の格子で全枚を読めない理由。 */
  blocked: ExportBlock | null;
  /** DICOM で全枚を出せない理由（合成表示が混じる、など）。 */
  dicomBlocked?: DicomBlock | null;
}

/**
 * 範囲の選択を、選べる組み合わせに直す。
 * - structural: 「シリーズ全体」自体を選べない理由（画面のまま・ROI 切り出し・合成表示など）。選べないときは current に戻す
 * - sizeBlocked: web の ZIP の見積もりが上限を超える。選んだまま、書き出しだけ止めて理由を出す
 */
export function resolveSeriesRange(a: {
  range: SeriesRange;
  content: ExportContent;
  crop: boolean;
  series: SeriesCaps | null;
  sink: "folder" | "zip";
  /** いま表示中の画像の大きさ（見積もりに使う）。まだ読めていなければ null。 */
  dims: { width: number; height: number } | null;
  scale: number;
  /** DICOM のときは、画素を読まないので画面のまま・切り出し・カラーの制約を受けない。 */
  format?: ExportFormat;
}): { range: SeriesRange; structural: "screen" | "crop" | ExportBlock | DicomBlock | null; sizeBlocked: SeriesBlockReason | null; estimate: ReturnType<typeof estimateSeriesExport> | null } {
  if (!a.series) return { range: "current", structural: null, sizeBlocked: null, estimate: null };
  const structural = a.format === "dicom" ? a.series.dicomBlocked ?? null
    : a.content === "screen" ? "screen" : a.crop ? "crop" : a.series.blocked;
  const range: SeriesRange = structural ? "current" : a.range;
  let estimate: ReturnType<typeof estimateSeriesExport> | null = null;
  let sizeBlocked: SeriesBlockReason | null = null;
  if (range === "series" && a.sink === "zip" && (a.content === "pixels" || a.content === "values")) {
    estimate = estimateSeriesExport({ count: a.series.count, width: a.dims?.width ?? 0, height: a.dims?.height ?? 0, content: a.content, scale: a.scale });
    sizeBlocked = estimate.blocked;
  }
  return { range, structural, sizeBlocked, estimate };
}
