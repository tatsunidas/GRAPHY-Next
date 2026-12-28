/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "threshold." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "threshold.title": "しきい値",
  "threshold.target": "対象 segment",
  "threshold.scope": "範囲",
  "threshold.scope.slice": "現在スライス",
  "threshold.scope.all": "全スライス",
  "threshold.apply": "適用",
  "threshold.hint": "下限・上限を変えると、その範囲の画素をアクティブ segment に塗ります。",
  "threshold.invalid": "下限が上限より大きいため、塗れません。",
};
export default dict;
