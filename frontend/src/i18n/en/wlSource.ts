/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "wlSource." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "wlSource.label": "Window from",
  "wlSource.header": "DICOM",
  "wlSource.computed": "Auto",
  "wlSource.user": "Manual",
  "wlSource.sync": "Sync",
  "wlSource.plugin": "Plugin",
  "wlSource.fallback.no-overlap": "Auto (DICOM window misses the data)",
  "wlSource.fallback.collapsed": "Auto (Rescale collapses the values)",
  "wlSource.fallbackDetail": "The DICOM window {{center}}/{{width}} shows no contrast, so the window is computed from the pixel values (value range {{min}} to {{max}}).",
};
export default dict;
