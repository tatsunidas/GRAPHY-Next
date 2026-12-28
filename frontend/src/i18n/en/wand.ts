/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "wand." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "wand.title": "Wand (region grow)",
  "wand.mode2d": "2D",
  "wand.mode3d": "3D",
  "wand.seed": "Seed (control point)",
  "wand.seedValue": "Signal value",
  "wand.connectivity": "Connectivity",
  "wand.threshold": "Threshold (tolerance)",
  "wand.thresholdInput": "Type a threshold value (apply on Enter or blur)",
  "wand.commit": "Apply",
  "wand.cancel": "Cancel",
  "wand.method": "Method",
  "wand.method.tolerance": "Tolerance",
  "wand.method.ge": "At least",
  "wand.method.le": "At most",
  "wand.method.range": "Range",
  "wand.lower": "Lower",
  "wand.upper": "Upper",
  "wand.value": "Threshold",
  "wand.count": "Voxels filled",
  "wand.truncated": "Stopped at the limit (4,000,000 voxels). The result is partial.",
  "wand.seedRejected": "The seed value does not satisfy the condition, so nothing was filled.",
  "wand.valueKind.calibrated": "Value used: rescaled value ({{unit}})",
  "wand.valueKind.calibratedNoUnit": "Value used: rescaled value",
  "wand.valueKind.stored": "Value used: pixel value (no rescale)",
  "wand.valueKind.luminance": "Value used: luminance (color image)",
};
export default dict;
