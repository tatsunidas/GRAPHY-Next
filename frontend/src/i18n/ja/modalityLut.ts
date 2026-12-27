/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "modalityLut." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "modalityLut.label": "Modality LUT",
  "modalityLut.applied": "表を適用（単位: {{unit}}）",
  "modalityLut.noUnit": "指定なし",
  "modalityLut.notApplied": "適用していません",
  "modalityLut.reason.xa": "Modality LUT は未適用（XA・XRF には当てません）",
  "modalityLut.reason.rescale": "Modality LUT は未適用（Rescale を使っています）",
  "modalityLut.reason.invalid": "Modality LUT は未適用（表の定義か画素の形が対象外）",
  "modalityLut.reason.noData": "Modality LUT は未適用（表のデータが無いか足りません）",
};
export default dict;
