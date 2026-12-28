/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// スライス列を動画（MP4）にするための純関数と、コマをためて MP4 にする sink。DOM・cornerstone は使わない。
// コマは原寸の画素から作る（画面は動かさない）。向き・切り出しは画素の並べ替えだけで、補間しない。
import { exportFileName } from "./imageExport";
import type { SeriesSink, SeriesSlice } from "./imageExportSeries";
import type { SeriesLayout } from "./seriesLayout";
import { buildStoredZip, type ZipEntry } from "./zipStore";

/** backend（MP4 の符号化）が受け取るコマ数の上限と同じ値。 */
export const MOVIE_MAX_FRAMES = 2000;
export const MOVIE_FPS_MIN = 1;
export const MOVIE_FPS_MAX = 60;

/**
 * 書き出すコマの位置（0 始まり）。入力の開始・終了は画面と同じ 1 始まり。
 * 範囲外は端に丸め、開始と終了が逆なら入れ替える。コマ数は floor((終了 − 開始) / 間隔) + 1。
 */
export function movieFrames(a: { count: number; start: number; end: number; step: number }): number[] {
  if (!(a.count >= 1)) return [];
  const clamp = (v: number) => Math.min(a.count, Math.max(1, Number.isFinite(v) ? Math.round(v) : 1));
  let s = clamp(a.start);
  let e = clamp(a.end);
  if (s > e) [s, e] = [e, s];
  const step = Math.max(1, Number.isFinite(a.step) ? Math.round(a.step) : 1);
  const out: number[] = [];
  for (let i = s; i <= e; i += step) out.push(i - 1);
  return out;
}

type Axis = "x" | "y";

/** 画面の右向き・下向きが、画像のどの軸のどちら向きか。あわせて、写す画素の範囲（両端を含む）。 */
export interface MovieFrameGeometry {
  right: { axis: Axis; sign: 1 | -1 };
  down: { axis: Axis; sign: 1 | -1 };
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

function axisOf(dx: number, dy: number): { axis: Axis; sign: 1 | -1 } | null {
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  const len = Math.hypot(dx, dy);
  if (!(len > 0)) return null;
  // 90° 単位の回転なら、一方の成分は 0。画素 1 個ぶんに満たない傾きだけ許す。
  if (ay / len < 1e-3) return { axis: "x", sign: dx > 0 ? 1 : -1 };
  if (ax / len < 1e-3) return { axis: "y", sign: dy > 0 ? 1 : -1 };
  return null;
}

/**
 * 画面に見えている範囲の四隅（画像の画素座標。画素の中心が整数。画面から見た 左上・右上・左下・右下）から、
 * コマの向きと写す範囲を決める。90° 単位でない回転は null。
 * `crop=false` は向きだけを使い、画像全体を写す。
 */
export function movieFrameGeometry(
  corners: readonly (readonly [number, number])[] | null | undefined, width: number, height: number, crop: boolean,
): MovieFrameGeometry | null {
  if (!corners || corners.length !== 4 || !(width >= 1) || !(height >= 1)) return null;
  const [tl, tr, bl] = corners;
  const right = axisOf(tr[0] - tl[0], tr[1] - tl[1]);
  const down = axisOf(bl[0] - tl[0], bl[1] - tl[1]);
  if (!right || !down || right.axis === down.axis) return null;
  let x0 = 0, x1 = width - 1, y0 = 0, y1 = height - 1;
  if (crop) {
    const xs = corners.map((p) => p[0]);
    const ys = corners.map((p) => p[1]);
    // 中心が見えている範囲に入る画素だけを写す。
    x0 = Math.max(0, Math.ceil(Math.min(...xs) - 1e-6));
    x1 = Math.min(width - 1, Math.floor(Math.max(...xs) + 1e-6));
    y0 = Math.max(0, Math.ceil(Math.min(...ys) - 1e-6));
    y1 = Math.min(height - 1, Math.floor(Math.max(...ys) + 1e-6));
    if (x1 < x0 || y1 < y0) return null;
  }
  return { right, down, x0, x1, y0, y1 };
}

/** コマの大きさ（画素の縦横比を直す前）。 */
export function movieFrameSize(g: MovieFrameGeometry): { width: number; height: number } {
  const nx = g.x1 - g.x0 + 1;
  const ny = g.y1 - g.y0 + 1;
  return g.right.axis === "x" ? { width: nx, height: ny } : { width: ny, height: nx };
}

/**
 * 1 枚分の画素を、画面と同じ向き・範囲に並べ替える。値は変えない。
 * 画素の縦横の間隔が違うときは、情報を減らさない側に最近傍で伸ばして実寸の比にする（印刷のキー画像と同じ規則）。
 * `spacing` は元画像の [行の間隔（縦）, 列の間隔（横）] mm。
 */
export function orientSlice(slice: SeriesSlice, g: MovieFrameGeometry, spacing?: readonly [number, number] | null): SeriesSlice {
  const { width: ow, height: oh } = movieFrameSize(g);
  const out = new Float32Array(ow * oh);
  const lo = { x: g.x0, y: g.y0 };
  const hi = { x: g.x1, y: g.y1 };
  for (let v = 0; v < oh; v++) {
    const b = g.down.sign > 0 ? lo[g.down.axis] + v : hi[g.down.axis] - v;
    for (let u = 0; u < ow; u++) {
      const a = g.right.sign > 0 ? lo[g.right.axis] + u : hi[g.right.axis] - u;
      const x = g.right.axis === "x" ? a : b;
      const y = g.right.axis === "x" ? b : a;
      out[v * ow + u] = slice.values[y * slice.width + x];
    }
  }
  // 並べ替え後の、横 1 画素・縦 1 画素の実寸。
  const colMm = spacing?.[1];
  const rowMm = spacing?.[0];
  const stepU = g.right.axis === "x" ? colMm : rowMm;
  const stepV = g.right.axis === "x" ? rowMm : colMm;
  const ratio = stepU && stepV && stepU > 0 && stepV > 0 ? stepV / stepU : 1;
  if (Math.abs(ratio - 1) < 0.005) return { ...slice, values: out, width: ow, height: oh, pixelSpacing: null };
  const sw = ratio > 1 ? ow : Math.round(ow / ratio);
  const sh = ratio > 1 ? Math.round(oh * ratio) : oh;
  const stretched = new Float32Array(sw * sh);
  for (let v = 0; v < sh; v++) {
    const sv = Math.min(oh - 1, Math.floor(((v + 0.5) * oh) / sh));
    for (let u = 0; u < sw; u++) {
      const su = Math.min(ow - 1, Math.floor(((u + 0.5) * ow) / sw));
      stretched[v * sw + u] = out[sv * ow + su];
    }
  }
  return { ...slice, values: stretched, width: sw, height: sh, pixelSpacing: null };
}

/**
 * 幅・高さを偶数にそろえる。奇数の辺は、端の 1 列（1 行）を複製して 1 つ増やす。
 * H.264（yuv420p）は奇数の辺を持てず、そのまま渡すと変換の側で画像全体が 1 画素ぶん縮小（補間）される。それを避ける。
 */
export function evenSlice(slice: SeriesSlice): SeriesSlice {
  const w = slice.width + (slice.width % 2);
  const h = slice.height + (slice.height % 2);
  if (w === slice.width && h === slice.height) return slice;
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const sy = Math.min(y, slice.height - 1);
    for (let x = 0; x < w; x++) out[y * w + x] = slice.values[sy * slice.width + Math.min(x, slice.width - 1)];
  }
  return { ...slice, values: out, width: w, height: h };
}

/** コマのファイル名（ZIP の中の並び順＝動画の順）。 */
export function movieFrameNames(count: number): string[] {
  return Array.from({ length: count }, (_, i) => `frame_${String(i + 1).padStart(5, "0")}.png`);
}

/** コマを並べる方向。スライス（位置の順）か、時相（同じ位置の時間の順）。 */
export type MovieDirection = "slice" | "phase";

/** 既定のファイル名。患者名・ID・日付は入れない。時相方向は末尾に `_T` を付ける。 */
export function movieFileName(meta: { modality?: string | null; seriesNumber?: number | null }, ext: "mp4" | "zip", direction: MovieDirection = "slice"): string {
  return exportFileName({ ...meta, format: "png" }).replace(/\.png$/, `${direction === "phase" ? "_T" : ""}.${ext}`);
}

/**
 * 時相方向の並び。チャンネル c・スライス位置 z（元画像の番号）の画像を、時相の順に集める。欠けた時相は除く。
 * `index` は時相 t の、並びの中の位置（t が欠けていれば 0）。
 */
export function moviePhaseIds(
  layout: Pick<SeriesLayout, "nT" | "zStack" | "hasImage" | "tLabels">, c: number, z: number, t: number,
): { ids: string[]; labels: string[]; index: number; excluded: number } {
  const ids: string[] = [];
  const labels: string[] = [];
  let index = 0;
  for (let ti = 0; ti < layout.nT; ti++) {
    const id = layout.zStack(c, ti)[z];
    if (!id || (layout.hasImage && !layout.hasImage(c, ti, z))) continue;
    if (ti === t) index = ids.length;
    ids.push(id);
    labels.push(layout.tLabels?.[ti] ?? String(ti + 1));
  }
  return { ids, labels, index, excluded: layout.nT - ids.length };
}

export type MovieSinkOutcome =
  | { kind: "saved" }
  | { kind: "save-canceled" }
  /** ffmpeg が無い。コマの ZIP を持っているので、利用者が望めば保存できる。 */
  | { kind: "needs-ffmpeg"; zip: Uint8Array }
  | { kind: "encode-failed"; status?: number };

export interface MovieSink extends SeriesSink {
  /** commit のあとの結果。commit 前・abort 後は null。 */
  outcome(): MovieSinkOutcome | null;
}

/**
 * コマ（PNG）をため、commit で ZIP → MP4 → 保存まで行う。abort で全部捨てる。
 * 符号化・保存の失敗は例外にせず outcome で返す（コマは作れているので、ZIP での保存へ進める）。
 */
export function createMovieSink(a: {
  fps: number;
  maxBytes: number;
  encode: (zip: Uint8Array, fps: number) => Promise<Uint8Array>;
  save: (mp4: Uint8Array) => Promise<{ ok: boolean }>;
  onEncoding?: () => void;
}): MovieSink {
  let entries: ZipEntry[] = [];
  let bytes = 0;
  let closed = false;
  let result: MovieSinkOutcome | null = null;
  return {
    async write(name, data) {
      if (closed) throw new Error("movie-closed");
      if (entries.length + 1 > MOVIE_MAX_FRAMES) throw new Error("movie-too-many");
      if (bytes + data.length > a.maxBytes) throw new Error("movie-too-large");
      entries.push({ name, data });
      bytes += data.length;
    },
    async commit() {
      if (closed) return;
      closed = true;
      const zip = buildStoredZip(entries);
      entries = [];
      a.onEncoding?.();
      let mp4: Uint8Array;
      try {
        mp4 = await a.encode(zip, a.fps);
      } catch (e) {
        const status = (e as { status?: number } | null)?.status;
        result = status === 422 ? { kind: "needs-ffmpeg", zip } : { kind: "encode-failed", status };
        return;
      }
      result = (await a.save(mp4)).ok ? { kind: "saved" } : { kind: "save-canceled" };
    },
    async abort() {
      closed = true;
      entries = [];
      bytes = 0;
      result = null;
    },
    outcome: () => result,
  };
}

/** 書き出しを選べない理由（窓に出す。文言は i18n）。 */
export type MovieBlock =
  | "single" | "video" | "frame-stack" | "overlay" | "color" | "rotation" | "view" | "suv-synthetic";

export interface MovieSource {
  /** いまの並び（実画像だけ。ThickSlab・断面切替の表示中は、その合成画像の並び）。 */
  ids: string[];
  /** いま表示している画像の、ids の中の位置（0 始まり）。 */
  index: number;
  /** 欠けていて並びから除いた枚数。 */
  excluded: number;
  /** 毎秒のコマ数の既定（シネ速度の設定）。 */
  fps: number;
  /** ThickSlab・断面切替の表示中。 */
  synthetic: boolean;
  /** このシリーズ（表示の形）では選べない理由。 */
  blocked: "video" | "frame-stack" | null;
  /** 時相方向の並び。XA・超音波のシネ・動画では null。 */
  phase: MoviePhaseSource | null;
}

export interface MoviePhaseSource {
  /** いまのチャンネル・スライス位置の、時相順の画像。欠けた時相は除く。 */
  ids: string[];
  /** ids と同じ並びの名前（連結したシリーズ名など。無ければ時相の番号）。 */
  labels: string[];
  /** 表示中の時相の、ids の中の位置（0 始まり）。 */
  index: number;
  /** 欠けていて並びから除いた時相の数。 */
  excluded: number;
  /** 時相方向を選べない理由。 */
  blocked: "one-phase" | "synthetic" | null;
}

/**
 * いま表示している画像。窓（W/L）の値はこの画像の単位なので、SUV の係数はこの画像のものを使う
 * （時間方向に連結したタイルでは、シリーズごとに係数が違いうる）。
 */
export function movieDisplayedId(source: Pick<MovieSource, "ids" | "index">): string | undefined {
  return source.ids[source.index];
}

/** コマの大きさが最初のコマと同じかを確かめる関数を作る。違えば、そのコマの番号（1 始まり）を入れた例外を投げる。 */
export function movieSizeGuard(message: (n: number) => string): (slice: SeriesSlice, i: number) => SeriesSlice {
  let first: { width: number; height: number } | null = null;
  return (slice, i) => {
    first ??= { width: slice.width, height: slice.height };
    if (slice.width !== first.width || slice.height !== first.height) throw new Error(message(i + 1));
    return slice;
  };
}
