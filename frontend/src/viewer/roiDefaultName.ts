/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */

/**
 * 新しく作る ROI の既定名（設定 `roi.defaultName`）。空＝従来どおり（塗りは「ROI n」、形は名前なし＝ツール名の表示）。
 * 設定は 2D ビューアの画面が読み込んで流し込む。ここは値の置き場だけ。
 */
let current = "";

export function setRoiDefaultName(v: unknown): void {
  current = typeof v === "string" ? v.trim() : "";
}

export function getRoiDefaultName(): string {
  return current;
}
