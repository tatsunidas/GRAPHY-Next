/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "study." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  // study browser
  "study.list.title": "スタディ一覧",
  "study.list.total": "全 {{n}} 件",
  "study.prompt": "検索条件を指定して検索してください。",
  "study.empty": "スタディがありません（受信/取り込み後に表示されます）。",
  "study.empty.filtered": "条件に合うスタディがありません。",
  "study.empty.conditions": "使っている条件:",
  "study.empty.clearPeriod": "期間の条件を外す",
  "study.empty.today": "（今日）",
  "study.empty.fuzzy": "（あいまい一致）",
  "study.empty.hidden": "非表示の検査は除いています",
  "study.actions.hide": "非表示にする",
  "study.actions.hide.note": "一覧から外します。画像は消えません。「非表示の検査も表示」から戻せます。",
  "study.actions.hide.result": "{{n}} 件を非表示にしました",
  "study.actions.unhide": "表示に戻す",
  "study.actions.unhide.result": "{{n}} 件を表示に戻しました",
  "study.actions.delete": "削除…",
  "study.actions.error": "操作できませんでした",
  "study.hidden.badge": "非表示",
  "study.hidden.show": "非表示の検査も表示（全体で {{n}} 件）",
  "study.report.final": "確定レポートあり（{{count}}件）",
  "study.report.draft": "下書きのみ（{{count}}件）",
};
export default dict;
