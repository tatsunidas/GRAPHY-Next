/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "threshold." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "threshold.title": "Threshold",
  "threshold.target": "Target segment",
  "threshold.scope": "Range",
  "threshold.scope.slice": "Current slice",
  "threshold.scope.all": "All slices",
  "threshold.apply": "Apply",
  "threshold.hint": "Change the lower or upper value to paint the pixels in that range into the active segment.",
  "threshold.invalid": "The lower value is greater than the upper value, so nothing is painted.",
};
export default dict;
