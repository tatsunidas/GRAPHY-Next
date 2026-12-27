/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "resample." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "resample.title": "リサンプル・切り抜き",
  "resample.loading": "読み込み中…",
  "resample.noGeometry": "このシリーズは位置情報（IOP/IPP）が無いためリサンプルできません",
  "resample.loadFailed": "読み込みに失敗しました",
  "resample.source": "元",
  "resample.countInfo": "読み込めた枚数 {{loaded}} / シリーズの枚数 {{total}}",
  "resample.isotropic": "等方",
  "resample.perAxis": "軸ごと",
  "resample.col": "列",
  "resample.row": "行",
  "resample.slice": "スライス",
  "resample.interp": "補間",
  "resample.linear": "線形",
  "resample.invalidSpacing": "間隔は 0 より大きい数で入力してください",
  "resample.output": "出力: {{cols}}×{{rows}}×{{n}}（約 {{mb}} MB）",
  "resample.confirmMemory": "出力が約 {{mb}} MB で、上限（{{limit}} MB）を超えます。続けますか？",
  "resample.saving": "保存中…",
  "resample.saved": "新しいシリーズを保存しました（{{n}} 枚）",
  "resample.saveFailed": "保存に失敗しました",
  "resample.save": "保存",
  "resample.close": "閉じる",
};
export default dict;
