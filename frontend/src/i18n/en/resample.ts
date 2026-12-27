/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "resample." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "resample.title": "Resample / Crop",
  "resample.loading": "Loading…",
  "resample.noGeometry": "This series has no position data (IOP/IPP) and cannot be resampled",
  "resample.loadFailed": "Failed to load",
  "resample.source": "Source",
  "resample.countInfo": "Slices loaded {{loaded}} / slices in series {{total}}",
  "resample.isotropic": "Isotropic",
  "resample.perAxis": "Per axis",
  "resample.col": "Col",
  "resample.row": "Row",
  "resample.slice": "Slice",
  "resample.interp": "Interpolation",
  "resample.linear": "Linear",
  "resample.invalidSpacing": "Enter spacings greater than 0",
  "resample.output": "Output: {{cols}}×{{rows}}×{{n}} (about {{mb}} MB)",
  "resample.confirmMemory": "The output is about {{mb}} MB, over the limit ({{limit}} MB). Continue?",
  "resample.saving": "Saving…",
  "resample.saved": "Saved a new series ({{n}} slices)",
  "resample.saveFailed": "Save failed",
  "resample.save": "Save",
  "resample.close": "Close",
};
export default dict;
