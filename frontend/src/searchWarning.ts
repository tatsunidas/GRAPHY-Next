import { useSyncExternalStore } from "react";

/**
 * 検索の相手（PACS）が条件を緩めた・断ったときの知らせ（応答ヘッダ X-Search-Warning）。
 * 検索のたびに置き換わり、知らせが無い検索では空になる。画面は検索条件の下に出す。
 */
export const SEARCH_WARNING_HEADER = "X-Search-Warning";

let current: string[] = [];
const listeners = new Set<() => void>();

export function setSearchWarnings(w: string[]): void {
  if (w.length === current.length && w.every((x, i) => x === current[i])) return;
  current = w;
  listeners.forEach((l) => l());
}

/** 応答ヘッダの値（URL エンコード済み・改行区切り）を知らせの一覧にする。無ければ空。 */
export function parseSearchWarning(header: string | null): string[] {
  if (!header) return [];
  try {
    return decodeURIComponent(header).split("\n").map((s) => s.trim()).filter(Boolean);
  } catch {
    return [header];
  }
}

export function useSearchWarnings(): string[] {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => current,
  );
}
