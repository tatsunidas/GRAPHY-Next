/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "pickSeries." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "pickSeries.title": "シリーズを選んでください",
  "pickSeries.filter.name": "患者名",
  "pickSeries.filter.id": "患者 ID",
  "pickSeries.filter.from": "検査日 から",
  "pickSeries.filter.to": "まで",
  "pickSeries.filter.modality": "種類",
  "pickSeries.limited": "選べる種類: {{list}}",
  "pickSeries.loading": "読み込み中…",
  "pickSeries.error": "検査を取得できません: {{message}}",
  "pickSeries.seriesError": "シリーズを取得できません",
  "pickSeries.empty": "条件に合う検査がありません",
  "pickSeries.unnamed": "（名前なし）",
  "pickSeries.images": "{{n}} 枚",
  "pickSeries.count": "{{n}} 件のシリーズを選択中",
  "pickSeries.clear": "選択を全部外す",
  "pickSeries.cancel": "取り消す",
  "pickSeries.ok": "決定（{{n}} 件）",
};
export default dict;
