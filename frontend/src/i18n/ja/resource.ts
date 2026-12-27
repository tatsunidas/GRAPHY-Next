/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "resource." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "resource.title": "資料",
  "resource.updated": "更新 {{date}}",
  "resource.open": "開く",
  "resource.contact": "管理者に連絡",
  "resource.contact.subject": "資料パネルについて",
  "resource.status.kept": "資料の設定ファイルに問題があるため、前回の有効な内容を表示しています。",
  "resource.status.none": "資料を読み込めません。管理者に連絡してください。",
};
export default dict;
