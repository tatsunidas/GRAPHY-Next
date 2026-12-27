/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "field." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  // fields (shared)
  "field.patientId": "患者ID",
  "field.patientName": "患者名",
  "field.studyDate": "検査日",
  "field.description": "説明",
  "field.instanceCount": "枚数",
  "field.modality": "モダリティ",
  "field.number": "#",
  "field.birthDate": "生年月日",
  "field.sex": "性別",
  "field.studyCount": "検査数",
  "field.report": "レポート",
  "field.status": "状態",
};
export default dict;
