/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "sr." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "sr.loading": "構造化レポートを読み込み中…",
  "sr.error": "構造化レポートを表示できません: {{reason}}",
  "sr.empty": "内容がありません。",
  "sr.untitled": "構造化レポート",
  "sr.items": "{{n}} 項目",
  "sr.truncated": "⚠ 内容が途中で切れています: {{reason}}",
  "sr.saveHtml": "HTML として保存",
  "sr.completion.COMPLETE": "完了",
  "sr.completion.PARTIAL": "一部のみ",
  "sr.verification.VERIFIED": "検証済み",
  "sr.verification.UNVERIFIED": "未検証",
  "sr.verifiedBy": "検証者",
  "sr.group.measurement": "計測",
  "sr.group.value": "値",
  "sr.group.unit": "単位",
  "sr.multi": "SR {{index}} / {{total}}",
};
export default dict;
