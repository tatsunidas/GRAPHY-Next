/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** Ctrl+Z / Ctrl+Shift+Z（Mac は ⌘）で、ROI・塗りの編集を取り消す・やり直す。 */
import { takeSideEffects } from "./writeGuard";
import { setEditSeriesResolver } from "./editHistory";
import { getRoiMaskMeta } from "./roiMaskStore";
import { utilities } from "@cornerstonejs/core";
import { state as csToolsState } from "@cornerstonejs/tools";
import { isTextEntryTarget, matchesCombo } from "../shortcuts/registry";
import { redoEdit, undoEdit } from "./editHistory";
import { installUpstreamHistory, type MemoStore } from "./upstreamHistory";
import { isInsideViewerOverlay } from "./viewerOverlay";

let users = 0;
const onKey = (e: KeyboardEvent) => {
  const redo = matchesCombo("Mod+Shift+Z", e);
  if (!redo && !matchesCombo("Mod+Z", e)) return;
  // 文字の入力中はブラウザの取り消しを使う。描いている途中の輪郭は戻さない。
  if (isTextEntryTarget(e.target) || isInsideViewerOverlay(e.target) || csToolsState.isInteractingWithTool) return;
  e.preventDefault();
  if (redo) redoEdit();
  else undoEdit();
};

/** 何か所から呼んでもリスナは 1 つ。戻り値で解除する。 */
export function installEditUndoKeys(): () => void {
  setEditSeriesResolver((id) => getRoiMaskMeta(id)?.scope?.seriesUid);
    installUpstreamHistory((utilities as unknown as { HistoryMemo: { DefaultHistoryMemo: MemoStore } }).HistoryMemo.DefaultHistoryMemo, takeSideEffects);
  if (users++ === 0) window.addEventListener("keydown", onKey);
  return () => {
    if (--users === 0) window.removeEventListener("keydown", onKey);
  };
}
