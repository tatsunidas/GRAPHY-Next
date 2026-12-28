/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "app." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  // app
  "app.subtitle": "最小構成 起動確認",
  "app.backendError": "バックエンドに接続できません: {{error}}",
  "app.connecting": "接続中…",
  "app.status.mode": "起動モード",
  "app.status.app": "アプリ",
  "app.status.version": "バージョン",
  "app.status.profiles": "Active profiles",
  "app.status.java": "Java",
  "app.mode.desktop": "デスクトップ (Electron / standalone)",
  "app.mode.web": "Web (ブラウザ)",
  "app.btn.db": "DB",
  "app.btn.dbTitle": "DB テーブル管理",
  "app.btn.settingsTitle": "環境設定",
};
export default dict;
