/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 所見リストの開閉と件数。パネル（本体の画面）と、ツールバー・解析メニューの入口の間だけで使う。
import { useSyncExternalStore } from "react";

export interface FindingsUi {
  /** この画面で所見が使えるか（standalone のビューア）。 */
  available: boolean;
  /** 開いている検査に AI の実行の記録があるか（0 件の実行も含む）。 */
  hasRuns: boolean;
  count: number;
  open: boolean;
}

let state: FindingsUi = { available: false, hasRuns: false, count: 0, open: false };
const listeners = new Set<() => void>();

export function setFindingsUi(next: Partial<FindingsUi>): void {
  const merged = { ...state, ...next };
  if ((Object.keys(merged) as (keyof FindingsUi)[]).every((k) => merged[k] === state[k])) return;
  state = merged;
  listeners.forEach((l) => l());
}

export const toggleFindingsPanel = () => setFindingsUi({ open: !state.open });

export function useFindingsUi(): FindingsUi {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    () => state,
  );
}
