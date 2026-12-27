/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "facility." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "facility.unavailable": "施設の資料の設定を読み込めません。",
  "facility.intro": "施設が用意した資料（リンク集・参照カード）の設定ファイル（JSON）を読み、メイン画面の「資料」節に出します。ファイルは読むだけで、実行はしません。リンクは https と mailto だけです。内容に患者情報を入れないでください。",
  "facility.path": "設定ファイル（.json）",
  "facility.save": "保存",
  "facility.saved": "保存しました。",
  "facility.serverSide": "このサーバーでは、設定ファイルの場所を管理者がサーバー側の設定（環境変数 GRAPHY_FACILITY_CONFIG_PATH）で決めています。ここからは変えられません。",
  "facility.webNote": "Web 版では、設定ファイルの場所はサーバー側の設定で決まります（管理者向け）。ここからは変えられません。",
  "facility.sec.status": "読み込みの状態",
  "facility.state.unconfigured": "未設定です。設定ファイルの場所を入れると、メイン画面に「資料」節が出ます。",
  "facility.state.ok": "読めました: {{groups}} グループ・{{items}} 項目（{{time}}）",
  "facility.state.missing": "設定ファイルが見つかりません。場所を確かめてください。",
  "facility.state.error": "読めません: {{reason}}{{where}}。{{kept}}",
  "facility.where": "（場所: {{path}}）",
  "facility.keptPrevious": "前回の有効な内容を表示しています。",
  "facility.nothingShown": "まだ表示できる内容がありません。",
  "facility.notices": "掲示 {{count}} 件を読み込みました（時刻になるとメイン画面の上部に出ます）。",
  "facility.noticeIssues": "掲示 {{count}} 件は、次の理由で表示しません。",
  "facility.err.time": "日時が正しくありません（例: 2026-12-01T22:00:00+09:00 のようにオフセットが必要です）",
  "facility.err.time-order": "終了が開始より後ではありません",
  "facility.doc": "設定ファイルの形と例は、利用者向け文書の「施設の資料パネル」を参照してください。",
  "facility.err.parse": "JSON として読めません",
  "facility.err.schema": "形式が違います",
  "facility.err.schema-version": "このアプリが知らない新しい版の形式です",
  "facility.err.limit": "件数・深さ・長さの上限を超えています",
  "facility.err.url": "リンクが https か mailto ではありません",
  "facility.err.id-duplicate": "id が重複しています",
  "facility.err.not-a-file": "ファイルではありません（フォルダでなく .json のファイルを指定してください）",
  "facility.err.extension-not-allowed": "拡張子が .json ではありません",
  "facility.err.file-too-large": "ファイルが大きすぎます（512 KiB まで）",
  "facility.err.decode-failed": "UTF-8 として読めません",
  "facility.err.read-failed": "ファイルを読めません",
  "facility.err.path-unreadable": "場所の指定が正しくありません",
  "facility.err.file-missing": "ファイルが見つかりません",
  "facility.err.unknown": "原因が分かりません",
};
export default dict;
