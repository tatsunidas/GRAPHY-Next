/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "vessel." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "vessel.noValue": "値なし（解析されていない区間）",
  "vessel.computedBy": "計算",
  "vessel.approximateGeometry": "⚠ 幾何の空間校正は近似です（値も近似）",
  "vessel.uncalibratedGeometry": "⚠ 幾何が未校正です。値の絶対量は信用できません",
  "vessel.noDiameter": "⚠ 内腔径が mm で出ていません（断面積を作れない入力）",
  "vessel.mixedMethod": "⚠ 2 方向で径の測り方が違います（断面積はどちらの意味でもありません）",
};
export default dict;
