/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 使用回数を数える機能の ID（desktop/usageFeatures.js と一致させる。テストが照合する）。
 * 数えるのは利用者の操作だけ（アシスタント・外部クライアントの操作は呼ばない）。desktop が無い・記録がオフなら何も起きない。
 */
import { desktop } from "../desktopBridge";
import type { ToolKind, ViewerKind } from "../mainscreen/Toolbar";

/** メイン画面から開く機能。型で漏れを防ぐ。 */
export const MAIN_USAGE_KINDS: Record<ViewerKind | ToolKind, true> = {
  "2d": true, "3d": true, mpr: true, slicer: true, virtualendo: true, qr: true, computejobs: true, assistant: true,
  export: true, send: true, nonDicomImport: true, anonymizer: true, tagExtractor: true, seriesExtractor: true, tagViewer: true,
  report: true, reportManager: true, aiReview: true, dose: true, taskLauncher: true, urlImport: true,
};

const send = (id: string) => desktop()?.countUsage?.(id);

export const countMainUsage = (kind: ViewerKind | ToolKind): void => send(`main.${kind}`);
export const countPluginUsage = (pluginId: string): void => send(`plugin.${pluginId}`);

/** 2D のツール。toolIds は `TOOL_IDS`（キーを ID にする）。 */
export function countTool2dUsage(toolName: string, toolIds: Record<string, string>): void {
  const key = Object.keys(toolIds).find((k) => toolIds[k] === toolName);
  if (key) send(`tool2d.${key}`);
}
