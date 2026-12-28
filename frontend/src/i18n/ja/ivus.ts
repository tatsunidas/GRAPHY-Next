/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "ivus." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "ivus.open": "IVUS 同期",
  "ivus.title": "IVUS / OCT とアンギオの同期",
  "ivus.accuracy": "⚠ 対応づけは ±{{mm}}mm 程度の近似です（心拍による血管の縦方向の動きを無視しています）。ステント端の位置決めに単独で使わないでください。",
  "ivus.angioSeries": "アンギオのシリーズ",
  "ivus.angioSeries.pick": "アンギオのシリーズを選んでください",
  "ivus.pane.angio": "アンギオ",
  "ivus.pane.tomo": "断層（IVUS / OCT）",
  "ivus.path.placeStart": "プルバックの開始点（カテーテル先端の初期位置）をクリックしてください。",
  "ivus.path.placeEnd": "プルバックの終了点をクリックしてください。",
  "ivus.path.done": "経路上をクリックすると、その位置の断層フレームへ移動します。",
  "ivus.path.clear": "経路を引き直す",
  "ivus.distance": "プルバック距離",
  "ivus.pullbackRate": "引き抜き速度",
  "ivus.pullbackLength": "引き抜きの長さ",
  "ivus.pathLength": "経路の長さ",
  "ivus.unavailable.noPullbackRate": "引き抜き速度（IVUSPullbackRate）が入っていないため、距離に換算できません。既定値では代用しません（装置が違うだけで全部ずれた数字になります）。",
  "ivus.unavailable.noFrameRate": "フレームレートが読めないため、距離に換算できません。",
  "ivus.unavailable.noTags": "プルバックのタグを読めませんでした。",
  "ivus.uncalibrated": "⚠ アンギオが未校正のため、経路上の位置（mm）を出せません。空間校正を済ませてください。",
  "ivus.lengthMismatch": "⚠ 経路の長さと引き抜きの長さが {{ratio}} 倍違います。経路を引き間違えている可能性があります（どちらが正しいかは判定できません）。",
  "ivus.markerClamped": "現在位置が経路の外にあるため、端に止めて表示しています。",
};
export default dict;
