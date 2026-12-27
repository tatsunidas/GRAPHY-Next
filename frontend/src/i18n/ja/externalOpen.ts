/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "externalOpen." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "externalOpen.title": "外部からの検査オープン",
  "externalOpen.invalid": "外部からの要求を受け付けられません: {{reason}}",
  "externalOpen.disabled": "外部から検査を開く要求を受け取りましたが、設定でオフになっているため開きませんでした。",
  "externalOpen.notFound.uid": "検査が見つかりません（UID {{uid}}）",
  "externalOpen.notFound.patient": "検査が見つかりません（患者 ID {{patientId}}・検査日 {{studyDate}}）",
  "externalOpen.seriesMissing": "指定されたシリーズが見つかりません（UID {{uid}}）。別のシリーズは開きませんでした。",
  "externalOpen.confirm": "外部から検査を開く要求がありました: 患者 {{patient}}（検査日 {{date}}）。開きますか？",
  "externalOpen.open": "開く",
  "externalOpen.choose": "同じ条件の検査が複数あります。開く検査を選んでください",
};
export default dict;
