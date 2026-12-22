/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 時刻指定の掲示の判定（純関数）。時刻の文字列は backend が解釈済みで、ここではエポックミリ秒を比べるだけ。
import { formatDateTime } from "../i18n/dateFormat";
import type { FacilityNotice } from "../settings/facilityView";
import { isSafeResourceUrl } from "./resourcePanelView";

const RANK = { outage: 0, maintenance: 1, info: 2 } as const;

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** 形を確かめ直す。安全でないリンクは捨てる。 */
export function sanitizeNotices(raw: unknown): FacilityNotice[] {
  if (!Array.isArray(raw)) return [];
  const out: FacilityNotice[] = [];
  for (const r of raw as Record<string, unknown>[]) {
    if (!r || typeof r.id !== "string" || typeof r.title !== "string") continue;
    if (r.severity !== "outage" && r.severity !== "maintenance" && r.severity !== "info") continue;
    const forced = r.forced === true;
    const startMs = num(r.startMs);
    const endMs = num(r.endMs);
    if (!forced && (startMs === null || endMs === null)) continue;
    const links = Array.isArray(r.links)
      ? (r.links as Record<string, unknown>[]).flatMap((l) => (l && typeof l.title === "string" && isSafeResourceUrl(l.url) ? [{ title: l.title, url: l.url }] : []))
      : [];
    out.push({ id: r.id, severity: r.severity, title: r.title, body: typeof r.body === "string" ? r.body : null, startMs, endMs, forced, links });
  }
  return out;
}

/** いま出す掲示（開始 ≤ now < 終了、または forced）。重いものから、同じなら開始の新しい順。 */
export function activeNotices(now: number, notices: readonly FacilityNotice[]): FacilityNotice[] {
  return notices
    .filter((n) => n.forced || (n.startMs !== null && n.endMs !== null && n.startMs <= now && now < n.endMs))
    .sort((a, b) => RANK[a.severity] - RANK[b.severity] || (b.startMs ?? -Infinity) - (a.startMs ?? -Infinity) || a.id.localeCompare(b.id));
}

/** `now` より後で最初の開始・終了の時刻。 */
export function nextBoundary(now: number, notices: readonly FacilityNotice[]): number | null {
  const later = notices.flatMap((n) => [n.startMs, n.endMs]).filter((t): t is number => t !== null && t > now);
  return later.length ? Math.min(...later) : null;
}

/** 端末の現地時刻（設定の書式）とオフセット。利用者が端末の時計と見比べられるように併記する。 */
export function formatNoticeTime(ms: number): string {
  const off = -new Date(ms).getTimezoneOffset();
  const min = Math.abs(off) % 60;
  const zone = `UTC${off < 0 ? "-" : "+"}${Math.floor(Math.abs(off) / 60)}${min ? `:${String(min).padStart(2, "0")}` : ""}`;
  return `${formatDateTime(ms)} (${zone})`;
}

// ── 閉じた掲示（info だけ閉じられる）。終了時刻が変われば別の掲示として出し直す ──
const KEY = "graphy.facility.dismissed";
export type Dismissed = Record<string, number | null>;

export const isDismissed = (n: FacilityNotice, d: Dismissed): boolean => n.severity === "info" && n.id in d && d[n.id] === n.endMs;

export function loadDismissed(): Dismissed {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return v && typeof v === "object" ? (v as Dismissed) : {};
  } catch {
    return {};
  }
}

export function saveDismissed(d: Dismissed): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(d));
  } catch {
    /* 保存できなくても、その場では閉じる */
  }
}
