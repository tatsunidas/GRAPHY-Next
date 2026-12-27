/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "vessel." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "vessel.noValue": "No value (segment not analysed)",
  "vessel.computedBy": "Computed by",
  "vessel.approximateGeometry": "⚠ The spatial calibration is approximate (so are the values)",
  "vessel.uncalibratedGeometry": "⚠ The geometry is uncalibrated; absolute values are not reliable",
  "vessel.noDiameter": "⚠ Lumen diameters are not in mm (cross-sections cannot be formed)",
  "vessel.mixedMethod": "⚠ The two views used different diameter methods (the area means neither)",
};
export default dict;
