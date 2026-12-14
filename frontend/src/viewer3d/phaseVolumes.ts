/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 3D ビューアの時相の切替（ページを読み直さず、同じ画像データの画素だけを入れ替える）の純関数。
 *
 * <p>時相の並びを決める・格子が起動時の時相と厳密に一致するか調べる・全時相を保持できるか見積もる・
 * 使えない理由を返す。描画・キャッシュには触れない。
 */
import type { VolumeGeom } from "../viewer/labelVolume";

/** 時相 1 つぶんの元。時間連結は別シリーズ、4D の 1 シリーズは同じシリーズの別の T。 */
export interface PhaseSource {
  /** ボリュームの ID に使う一意な鍵。 */
  key: string;
  /** 見出し（時間連結はシリーズ名、4D は「T n」）。 */
  label: string;
  studyUid: string;
  seriesUid: string;
  c: number;
  t: number;
}

/** 2D から渡す、時間連結の時相の元（検査・シリーズ・見出し）。 */
export interface PhasePartLike {
  study: { studyInstanceUid: string };
  series: { seriesInstanceUid: string };
}

/**
 * 時相の並びを決める。
 * <ul>
 * <li>時間連結から開いた（`parts` あり）: 連結の各シリーズが 1 時相。</li>
 * <li>4D の 1 シリーズ（`nT` ≧ 2）: 同じシリーズの T = 0 … nT-1。</li>
 * </ul>
 * 時相が 1 つしか作れないときは空の並びを返す（時相の操作を出さない）。
 */
export function phaseList(args: {
  studyUid: string;
  seriesUid: string;
  c: number;
  nT: number;
  parts?: { part: PhasePartLike; label: string }[];
}): PhaseSource[] {
  if (args.parts && args.parts.length >= 2) {
    return args.parts.map((p, i) => ({
      key: `p${i}`,
      label: p.label,
      studyUid: p.part.study.studyInstanceUid,
      seriesUid: p.part.series.seriesInstanceUid,
      c: args.c,
      t: 0,
    }));
  }
  if (args.nT >= 2) {
    return Array.from({ length: args.nT }, (_, t) => ({
      key: `t${t}`,
      label: `T${t + 1}`,
      studyUid: args.studyUid,
      seriesUid: args.seriesUid,
      c: args.c,
      t,
    }));
  }
  return [];
}

export type GridDiff = "dims" | "spacing" | "origin" | "direction";

/** 起動時の時相と同じ格子か。違う項目を返す（一致なら空）。許容は 1e-4（mm・方向余弦）。 */
export function gridDiff(a: VolumeGeom, b: VolumeGeom, tol = 1e-4): GridDiff[] {
  const out: GridDiff[] = [];
  const near = (x: ArrayLike<number>, y: ArrayLike<number>) => x.length === y.length && Array.from(x).every((v, i) => Math.abs(v - y[i]) <= tol);
  if (a.dims.length !== b.dims.length || a.dims.some((v, i) => v !== b.dims[i])) out.push("dims");
  if (!near(a.spacing, b.spacing)) out.push("spacing");
  if (!near(a.origin, b.origin)) out.push("origin");
  if (!near(a.direction, b.direction)) out.push("direction");
  return out;
}

export type PhaseUnavailable = "single-phase" | "calibrated" | "resampled" | "video";

/** 時相の操作を出せるか。出せないときは理由（画面では i18n のキー）。 */
export function phaseAvailability(args: {
  phaseCount: number;
  calScale: number;
  resampled: boolean;
  video?: boolean;
}): { ok: true } | { ok: false; reason: PhaseUnavailable } {
  if (args.video) return { ok: false, reason: "video" };
  if (args.phaseCount < 2) return { ok: false, reason: "single-phase" };
  // 校正（SUV など）の倍率は時相ごとに違いうるので、校正を掛けている間は切り替えない。
  if (args.calScale !== 1) return { ok: false, reason: "calibrated" };
  if (args.resampled) return { ok: false, reason: "resampled" };
  return { ok: true };
}

/**
 * 全時相を保持できるか。1 時相の画素のバイト数 × 時相数に、描画用の複製（image キャッシュ＋ vtk の 2 本）を足して予算と比べる。
 * 保持できなければ、切り替えのたびにその時相を作り、前の時相はキャッシュから外す（再生は止める）。
 */
export function phaseHoldPlan(args: { volumeBytes: number; phaseCount: number; budgetBytes: number }): { hold: boolean; neededBytes: number } {
  const neededBytes = args.volumeBytes * args.phaseCount + args.volumeBytes * 2;
  return { hold: args.volumeBytes > 0 && neededBytes <= args.budgetBytes, neededBytes };
}

/** 再生の次の時相。`loop` が偽なら最後で止まる（null）。 */
export function nextPhase(index: number, count: number, loop: boolean): number | null {
  if (count < 2) return null;
  if (index + 1 < count) return index + 1;
  return loop ? 0 : null;
}

/** 範囲外は端に丸める（MCP の `index`）。整数でなければ null。 */
export function clampPhase(index: unknown, count: number): number | null {
  if (typeof index !== "number" || !Number.isFinite(index) || !Number.isInteger(index) || count < 1) return null;
  return Math.min(Math.max(0, index), count - 1);
}

/** 時相ごとのボリューム ID。起動時のシリーズ UID の ID と同じ名前空間に置く。 */
export function phaseVolumeId(base: string, p: Pick<PhaseSource, "key" | "c" | "t">): string {
  return `${base}|ph:${p.key}|c${p.c}|t${p.t}`;
}
