/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "usage." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "usage.enable": "この端末で機能の使用回数を記録する",
  "usage.note": "この端末の中だけに、機能ごとの回数を日別に記録します。外へは送りません。患者・利用者は識別しません。",
  "usage.scope": "数えるのは一部の機能です（プラグインの起動・2D のツール・メイン画面の機能）。AI や外部クライアントの操作は数えません。",
  "usage.last30": "直近 30 日",
  "usage.empty": "記録はありません。",
  "usage.export": "CSV で書き出す…",
  "usage.exported": "書き出しました。",
  "usage.clear": "記録を消す",
  "usage.clearConfirm": "すべての記録を消します。元に戻せません。",
  "usage.clearOk": "消す",
  "usage.clearCancel": "やめる",
  "usage.refresh": "表示を更新",
  "usage.failed": "できませんでした。",
  "usage.file": "記録の場所: {{path}}",
  "usage.prefsError": "設定が読めなかったため、記録はオフに戻しています。",
  "usage.statsError": "記録ファイルが読めないため、追加の記録を止めています。「記録を消す」で再開します。",
  "usage.desktopOnly": "使用状況の記録は、デスクトップ版で使えます。",
  "usage.mainWindowOnly": "この設定は、メインの画面から開いてください。",
};
export default dict;
