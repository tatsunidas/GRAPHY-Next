/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "modalityLut." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "modalityLut.label": "Modality LUT",
  "modalityLut.applied": "Table applied (unit: {{unit}})",
  "modalityLut.noUnit": "unspecified",
  "modalityLut.notApplied": "Not applied",
  "modalityLut.reason.xa": "Modality LUT not applied (not used for XA/XRF)",
  "modalityLut.reason.rescale": "Modality LUT not applied (Rescale is used)",
  "modalityLut.reason.invalid": "Modality LUT not applied (unsupported table or pixel format)",
  "modalityLut.reason.noData": "Modality LUT not applied (table data missing or too short)",
};
export default dict;
