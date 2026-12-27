/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "field." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  // fields (shared)
  "field.patientId": "Patient ID",
  "field.patientName": "Patient Name",
  "field.studyDate": "Study Date",
  "field.description": "Description",
  "field.instanceCount": "Images",
  "field.modality": "Modality",
  "field.number": "#",
  "field.birthDate": "Birth Date",
  "field.sex": "Sex",
  "field.studyCount": "Studies",
  "field.report": "Report",
  "field.status": "Status",
};
export default dict;
