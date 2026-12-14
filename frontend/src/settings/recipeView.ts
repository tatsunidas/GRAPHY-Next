/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 自動化のレシピ（取り寄せ → 送信）の画面の純ロジック。型は backend の /api/recipes と同じ形。 */

export type DateKind = "today" | "yesterday" | "pastDays" | "any";

export interface Recipe {
  id: string;
  name: string;
  sourceAet: string;
  destAet: string;
  modality: string | null;
  dateRange: { kind: DateKind; days?: number };
  skipMcpConfirm: boolean;
}

export interface PreviewStudy {
  studyUid: string;
  patientName: string;
  patientId: string;
  studyDate: string;
  modalities: string[];
  instances: number | null;
}

export interface RecipePreview {
  studies: PreviewStudy[];
  total: number;
}

export type RunState = "QUEUED" | "RUNNING" | "DONE" | "INCOMPLETE" | "FAILED" | "CANCELLED";

export interface RunStatus {
  runId: string;
  state: RunState;
  total: number;
  retrieved: number;
  sent: number;
  failed: number;
  error: string | null;
}

export const MAX_NAME = 60;
export const MAX_DAYS = 30;
/** 1 回で扱える検査の上限（backend と同じ。超えると too-many で実行されない）。 */
export const MAX_STUDIES = 20;
export const DATE_KINDS: DateKind[] = ["today", "yesterday", "pastDays", "any"];
export const MODALITIES = ["CT", "MR", "CR", "DX", "US", "XA", "NM", "PT", "MG", "RF"];

export function emptyRecipe(): Recipe {
  return { id: "", name: "", sourceAet: "", destAet: "", modality: null, dateRange: { kind: "today" }, skipMcpConfirm: false };
}

/** 入力の誤り（画面の入力欄ごとのコード）。空配列なら保存できる。 */
export function recipeErrors(r: Recipe, all: Recipe[]): string[] {
  const e: string[] = [];
  const name = r.name.trim();
  if (name.length < 1 || name.length > MAX_NAME) e.push("name");
  else if (all.some((o) => o.id !== r.id && o.name.trim() === name)) e.push("nameDup");
  if (!r.sourceAet) e.push("source");
  if (!r.destAet) e.push("dest");
  if (r.sourceAet && r.sourceAet === r.destAet) e.push("same");
  if (r.dateRange.kind === "pastDays") {
    const d = r.dateRange.days;
    if (!Number.isInteger(d) || (d as number) < 1 || (d as number) > MAX_DAYS) e.push("days");
  }
  return e;
}

/** 「確認を省く」をオフからオンにするとき（理由を読んだ上のチェックが要る）。 */
export function needsSkipAck(before: Recipe | undefined, after: Recipe): boolean {
  return after.skipMcpConfirm && !(before?.skipMcpConfirm ?? false);
}

export function canSaveRecipe(r: Recipe, all: Recipe[], before: Recipe | undefined, ack: boolean): boolean {
  return recipeErrors(r, all).length === 0 && (!needsSkipAck(before, r) || ack);
}

/** 保存する形へ整える（名前の前後の空白、pastDays 以外の days を落とす、空のモダリティは null）。 */
export function normalizeRecipe(r: Recipe): Recipe {
  const dr = r.dateRange.kind === "pastDays" ? { kind: r.dateRange.kind, days: r.dateRange.days } : { kind: r.dateRange.kind };
  return { ...r, name: r.name.trim(), modality: r.modality ? r.modality : null, dateRange: dr };
}

export function dateRangeKey(k: DateKind): string {
  return `recipe.date.${k}`;
}

export function isTerminal(s: RunState): boolean {
  return s === "DONE" || s === "INCOMPLETE" || s === "FAILED" || s === "CANCELLED";
}

export function stateKey(s: RunState): string {
  return `recipe.state.${s.toLowerCase()}`;
}

export function stateColor(s: RunState): string {
  switch (s) {
    case "DONE":
      return "#2e5d27";
    case "INCOMPLETE":
      return "#8a5a00";
    case "FAILED":
      return "#b00020";
    default:
      return "#33404d";
  }
}

const KNOWN_ERRORS = ["query-failed", "retrieve-failed", "connect-failed", "send-failed", "destination-missing", "too-many", "no-studies", "busy", "unknown-recipe", "not-in-preview"];

/** backend の固定コードを i18n キーへ。知らないコードは汎用の文言（コードは画面に出さない）。 */
export function errorKey(code: string | null | undefined): string {
  return code && KNOWN_ERRORS.includes(code) ? `recipe.err.${code}` : "recipe.err.generic";
}

/** HttpError の本文 {error:"..."} からコードを取り出す。 */
export function errorCodeOf(e: unknown): string | null {
  const d = (e as { detail?: Record<string, unknown> | null } | null)?.detail;
  return d && typeof d.error === "string" ? d.error : null;
}

/** 進捗の割合（0..100）。検査単位で、取り寄せと送信の小さいほうを「終わった」とみなす。total が 0 なら 0。 */
export function progressPercent(s: Pick<RunStatus, "total" | "retrieved" | "sent" | "failed">): number {
  if (s.total <= 0) return 0;
  const done = Math.min(s.total, Math.max(0, s.sent + s.failed));
  return Math.round((done / s.total) * 100);
}

/** 実行する検査の UID（preview の全件）。 */
export function previewUids(p: RecipePreview): string[] {
  return p.studies.map((s) => s.studyUid);
}
