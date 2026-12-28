/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
const dict: Record<string, string> = {
  "rtplan.failed": "RT Plan を読み込めませんでした。",
  "rtplan.none": "このシリーズに RT Plan がありません。",
  "rtplan.absent": "記載なし",
  "rtplan.summary": "分割回数 {{fractions}}　／　処方線量 {{dose}}　／　ビーム {{beams}}　／　MU の合計（1 回分） {{mu}}",
  "rtplan.col.number": "#",
  "rtplan.col.name": "名前",
  "rtplan.col.type": "種類",
  "rtplan.col.radiation": "線質",
  "rtplan.col.energy": "エネルギー",
  "rtplan.col.gantry": "ガントリー",
  "rtplan.col.collimator": "コリメータ",
  "rtplan.col.couch": "寝台",
  "rtplan.col.mu": "MU",
  "rtplan.col.controlPoints": "制御点",
  "rtplan.col.field": "照射野（ジョー）",
  "rtplan.col.cumulativeMu": "累積 MU",
};
export default dict;
