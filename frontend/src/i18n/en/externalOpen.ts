/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "externalOpen." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "externalOpen.title": "Open from outside",
  "externalOpen.invalid": "The request from outside was not accepted: {{reason}}",
  "externalOpen.disabled": "A request to open a study from outside was received, but it is turned off in Settings, so nothing was opened.",
  "externalOpen.notFound.uid": "Study not found (UID {{uid}})",
  "externalOpen.notFound.patient": "Study not found (patient ID {{patientId}}, study date {{studyDate}})",
  "externalOpen.seriesMissing": "The requested series was not found (UID {{uid}}). No other series was opened.",
  "externalOpen.confirm": "A request to open a study from outside arrived: patient {{patient}} (study date {{date}}). Open it?",
  "externalOpen.open": "Open",
  "externalOpen.choose": "Several studies match. Choose the one to open",
};
export default dict;
