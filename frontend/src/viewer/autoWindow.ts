/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 自動の窓（画素の分布から決める W/L）と、3D の初期の窓の決め方。
 * 自動の窓は、2D・MPR・3D・融合・重畳・画像の書き出し・Slicer がすべて {@link autoWindowFromScalars} で決める。
 *
 * 3D の初期の窓の優先順は **2D で利用者が決めた窓 ＞ DICOM の窓タグ ＞ 自動窓**。設定で「全範囲」を選ぶと、いつも値域の全部。
 *
 * 全範囲のままだと、外れ値（PET の最大値など）に引かれて画像が暗くなる。自動窓は、画素の分布の
 * **両端 1/256 を外した範囲**を窓にする。画面は 256 階調なので、両端の 1 階調分の画素数は、どの階調にも
 * 区別して表せない（見た目に合わせて選んだ値ではなく、階調数から決まる）。
 *
 * 値は呼び出し側の空間（校正があれば校正値）。純関数で、画面・DICOM には触れない。
 */
import { dataRangeWithoutPadding, type ValueRange } from "./pixelPadding";
import type { WindowFallbackReason, WindowOrigin } from "./windowSource";

export interface Win {
  center: number;
  width: number;
}

export type InitialWindowMode = "auto" | "full";

/** 表示の階調数。自動窓の外す割合（両端それぞれ 1/階調数）の根拠。 */
export const DISPLAY_GRAY_LEVELS = 256;

/** 走査する画素数の上限（これを超えるときは等間隔に間引く）。 */
const MAX_SAMPLES = 2_000_000;

/** 値域の全部（幅の下限を置かない: 値域 0.001 の ADC を潰さない）。 */
export function fullRangeWindow(range: [number, number]): Win {
  const [mn, mx] = range;
  return { center: (mn + mx) / 2, width: mx > mn ? mx - mn : 1 };
}

/**
 * 画素の分布から窓を求める。下端・上端は、有限な画素の累積分布の `fraction`・`1 - fraction`
 * （既定は両端 1/256）。外した残りが 1 つの値に潰れるとき（ほとんど背景のマスクなど）は、最小〜最大にする。
 * `exclude`（余白の値の区間）の画素は数えない。値が一様・数える画素が 2 つ未満なら null。
 */
export function autoWindowFromScalars(
  scalars: ArrayLike<number>,
  fraction = 1 / DISPLAY_GRAY_LEVELS,
  exclude?: ValueRange | null,
): Win | null {
  const len = scalars.length;
  if (!len) return null;
  const step = Math.max(1, Math.ceil(len / MAX_SAMPLES));
  const buf = new Float32Array(Math.ceil(len / step));
  let n = 0;
  for (let i = 0; i < len; i += step) {
    const v = scalars[i];
    if (!Number.isFinite(v) || (exclude && v >= exclude.lo && v <= exclude.hi)) continue;
    buf[n++] = v;
  }
  if (n < 2) return null;
  const sorted = buf.subarray(0, n).sort();
  let lo = sorted[Math.floor(fraction * (n - 1))];
  let hi = sorted[Math.ceil((1 - fraction) * (n - 1))];
  if (!(hi > lo)) {
    // 間引いた標本から外れる少数の値（まばらなマスク）も拾えるように、全画素を見る。
    const full = dataRangeWithoutPadding(scalars, exclude);
    if (full) ({ lo, hi } = full);
  }
  if (!(hi > lo)) return null;
  return { center: (lo + hi) / 2, width: hi - lo };
}

/** 値が一様なときの自動の窓の幅（中心はその値）。 */
export const FLAT_WINDOW_WIDTH = 1;

/** {@link autoWindowFromScalars} に、値が一様なときの窓（その値を中心にする）を足したもの。有限の値が無ければ null。 */
export function autoWindowOrFlat(scalars: ArrayLike<number>, exclude?: ValueRange | null, fraction?: number): Win | null {
  const w = autoWindowFromScalars(scalars, fraction, exclude);
  if (w) return w;
  const r = dataRangeWithoutPadding(scalars, exclude);
  return r ? { center: r.lo, width: FLAT_WINDOW_WIDTH } : null;
}

/**
 * DICOM の窓タグ（voiLutModule の windowCenter / windowWidth。配列のことがある）から窓を作る。
 * `scale` は校正の係数（モダリティ値 → 3D の値）。無効なら null。
 */
export function tagWindowFromVoiLut(m: unknown, scale = 1): Win | null {
  if (!m || typeof m !== "object") return null;
  const r = m as { windowCenter?: unknown; windowWidth?: unknown };
  const c = Number(Array.isArray(r.windowCenter) ? r.windowCenter[0] : r.windowCenter);
  const w = Number(Array.isArray(r.windowWidth) ? r.windowWidth[0] : r.windowWidth);
  if (!Number.isFinite(c) || !(w > 0) || !(scale > 0) || !Number.isFinite(scale)) return null;
  return { center: c * scale, width: w * scale };
}

/**
 * シリーズの窓タグ。**スライスごとに窓が違うとき（各スライスの最小〜最大を入れる装置がある）は、
 * シリーズ全体のコントラスト指定ではない**ので null（自動窓へ）。複数のスライスの voiLutModule を渡す
 * （先頭・中央・末尾など）。すべて有効で、中心・幅が同じときだけ窓を返す。
 */
export function seriesTagWindow(mods: unknown[], scale = 1): Win | null {
  const ws = mods.map((m) => tagWindowFromVoiLut(m, scale));
  const first = ws[0];
  if (!first || ws.some((w) => !w)) return null;
  const tol = 1e-6 * Math.max(1, Math.abs(first.width));
  const same = ws.every((w) => Math.abs(w!.center - first.center) <= tol && Math.abs(w!.width - first.width) <= tol);
  return same ? first : null;
}

export interface InitialWindowInput {
  mode: InitialWindowMode;
  /** 2D で利用者が決めた窓（3D の値の空間）と、その出自。 */
  ctxWindow?: (Win & { source?: WindowOrigin }) | null;
  /** DICOM の窓タグ（3D の値の空間）。 */
  tagWindow?: Win | null;
  scalars: ArrayLike<number>;
  range: [number, number];
  /** 余白の値の区間（3D の値の空間）。自動窓では数えない。 */
  padding?: ValueRange | null;
}

/** 窓が値域の全部を覆うか。覆うなら、コントラストの指定がないのと同じ。 */
function coversRange(w: Win, [mn, mx]: [number, number]): boolean {
  return w.center - w.width / 2 <= mn && w.center + w.width / 2 >= mx;
}

/** 窓が値域とまったく交わらないか（画面が 1 色になる）。 */
function missesRange(w: Win, [mn, mx]: [number, number]): boolean {
  return !(mx > w.center - w.width / 2 && mn < w.center + w.width / 2);
}

function valid(w: Win | null | undefined): w is Win {
  return !!w && Number.isFinite(w.center) && w.width > 0 && Number.isFinite(w.width);
}

/** 優先順（2D の窓 ＞ タグ ＞ 自動窓）で初期窓を決める。出自も返す。 */
export function resolveInitialWindow(p: InitialWindowInput): { win: Win; source: WindowOrigin; reason?: WindowFallbackReason } {
  if (p.mode === "full") return { win: fullRangeWindow(p.range), source: "computed" };
  if (valid(p.ctxWindow)) {
    return { win: { center: p.ctxWindow.center, width: p.ctxWindow.width }, source: p.ctxWindow.source ?? "user" };
  }
  let reason: WindowFallbackReason | undefined;
  if (valid(p.tagWindow) && !coversRange(p.tagWindow, p.range)) {
    if (!missesRange(p.tagWindow, p.range)) return { win: p.tagWindow, source: "header" };
    reason = "no-overlap";
  }
  const auto = autoWindowFromScalars(p.scalars, undefined, p.padding) ?? fullRangeWindow(p.range);
  return { win: auto, source: "computed", ...(reason ? { reason } : {}) };
}

export function parseInitialWindowMode(v: unknown): InitialWindowMode {
  return v === "full" ? "full" : "auto";
}

/**
 * 2D で利用者が決めた窓を、3D へ渡す形（校正値の空間）にする。自動の窓（DICOM の窓・計算した窓）は渡さない
 * （3D が自分で決める）。`voi` はモダリティ値の空間、`scale` は校正の係数（無ければ 1）。
 */
export function adjustedWindowForViewer3d(
  voi: Win | null,
  source: WindowOrigin | null | undefined,
  scale = 1,
): (Win & { source: WindowOrigin }) | undefined {
  if (!voi || !source || source === "header" || source === "computed") return undefined;
  if (!(voi.width > 0) || !(scale > 0) || !Number.isFinite(scale)) return undefined;
  return { center: voi.center * scale, width: voi.width * scale, source };
}
