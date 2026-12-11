/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * ツールバーの利用者設定（表示・非表示と、グループ内の順序）。
 *
 * <p>PC・ブラウザごと（localStorage）。作りは `mainscreen/listColumns.ts` と同じで、保存すると同じウィンドウへは
 * カスタムイベント、別ウィンドウへは storage イベントで届く。保存するのは項目の ID だけで、
 * 項目の定義（表示名・動作）は各ツールバーが持つ。
 */
import { useMemo, useSyncExternalStore } from "react";

export type ToolbarId = "main" | "viewer2d";

/** 設定の対象になる項目。 */
export interface ToolbarEntry {
  id: string;
  group: string;
  /** 隠せない項目。 */
  fixed?: boolean;
  /** 今の構成（デモ版・standalone など）で出せるか。出せない項目も順序の記憶は保つ。 */
  available: boolean;
}

export interface ToolbarPrefs {
  hidden: string[];
  order: string[];
}

export const TOOLBAR_KEY = "graphy.toolbar";
const EVENT = "graphy:toolbar-changed";
const EMPTY: ToolbarPrefs = { hidden: [], order: [] };

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

function parseAll(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const v: unknown = JSON.parse(raw);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function parseToolbarPrefs(raw: string | null | undefined, toolbar: ToolbarId): ToolbarPrefs {
  const one = parseAll(raw)[toolbar];
  if (!one || typeof one !== "object") return EMPTY;
  const o = one as { hidden?: unknown; order?: unknown };
  return { hidden: strings(o.hidden), order: strings(o.order) };
}

function readRaw(): string {
  try {
    return localStorage.getItem(TOOLBAR_KEY) ?? "";
  } catch {
    return "";
  }
}

/** null を渡すと、そのツールバーを既定に戻す。 */
export function saveToolbarPrefs(toolbar: ToolbarId, prefs: ToolbarPrefs | null): void {
  const all = parseAll(readRaw());
  if (prefs) all[toolbar] = prefs;
  else delete all[toolbar];
  try {
    localStorage.setItem(TOOLBAR_KEY, JSON.stringify(all));
  } catch {
    /* 保存できなければ、この設定は残らない */
  }
  window.dispatchEvent(new Event(EVENT));
}

function subscribe(handler: () => void): () => void {
  window.addEventListener(EVENT, handler);
  window.addEventListener("storage", handler);
  return () => {
    window.removeEventListener(EVENT, handler);
    window.removeEventListener("storage", handler);
  };
}

export function useToolbarPrefs(toolbar: ToolbarId): ToolbarPrefs {
  const raw = useSyncExternalStore(subscribe, readRaw, () => "");
  return useMemo(() => parseToolbarPrefs(raw, toolbar), [raw, toolbar]);
}

/**
 * 利用者の順序を当てた全項目。グループの並びは定義のまま。順序の記録に無い項目（版が上がって増えた分）は、
 * 定義で直前にある項目の後ろ（無ければグループの先頭）に入る。
 */
export function orderedEntries<T extends ToolbarEntry>(items: readonly T[], prefs: ToolbarPrefs): T[] {
  const rank = new Map(prefs.order.map((id, i) => [id, i]));
  const groups = [...new Set(items.map((i) => i.group))];
  return groups.flatMap((g) => {
    const defaults = items.filter((i) => i.group === g);
    const result = defaults.filter((i) => rank.has(i.id)).sort((a, b) => rank.get(a.id)! - rank.get(b.id)!);
    defaults.forEach((item, at) => {
      if (rank.has(item.id)) return;
      const after = at === 0 ? -1 : result.indexOf(defaults[at - 1]);
      result.splice(after + 1, 0, item);
    });
    return result;
  });
}

export const isShown = (entry: ToolbarEntry, prefs: ToolbarPrefs): boolean =>
  entry.available && (!!entry.fixed || !prefs.hidden.includes(entry.id));

export function visibleEntries<T extends ToolbarEntry>(items: readonly T[], prefs: ToolbarPrefs): T[] {
  return orderedEntries(items, prefs).filter((i) => isShown(i, prefs));
}

export function setEntryShown(prefs: ToolbarPrefs, id: string, shown: boolean): ToolbarPrefs {
  const hidden = prefs.hidden.filter((h) => h !== id);
  return { ...prefs, hidden: shown ? hidden : [...hidden, id] };
}

/** 同じグループの、出せる項目どうしで 1 つ動かす。動かせなければ null。 */
export function moveEntry<T extends ToolbarEntry>(items: readonly T[], prefs: ToolbarPrefs, id: string, delta: -1 | 1): ToolbarPrefs | null {
  const all = orderedEntries(items, prefs);
  const from = all.findIndex((i) => i.id === id);
  if (from < 0) return null;
  let to = from + delta;
  while (all[to] && all[to].group === all[from].group && !all[to].available) to += delta;
  if (!all[to] || all[to].group !== all[from].group) return null;
  const next = all.map((i) => i.id);
  [next[from], next[to]] = [next[to], next[from]];
  return { ...prefs, order: next };
}
