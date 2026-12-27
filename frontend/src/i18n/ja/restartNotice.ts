/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "restartNotice." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "restartNotice.message": "自局の DICOM 設定が変更されました。SCP リスナーに反映するにはアプリの再起動が必要です。",
  "restartNotice.messagePlugin": "プラグインの構成が変更されました。反映するにはアプリの再起動が必要です。",
  "restartNotice.restart": "今すぐ再起動",
  "restartNotice.restarting": "再起動中…",
  "restartNotice.manual": "手動でアプリを再起動してください。",
};
export default dict;
