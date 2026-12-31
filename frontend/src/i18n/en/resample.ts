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
  "resample.range": "Range",
  "resample.rangeAll": "Whole volume",
  "resample.rangeBox": "Box",
  "resample.boxCenter": "Center mm",
  "resample.boxSize": "Size mm",
  "resample.useRoiCenter": "Use the selected ROI center",
  "resample.noRoi": "Select an ROI before opening this dialog.",
  "resample.autoCrop": "Auto crop",
  "resample.noBorder": "No constant border was found, so the whole volume is kept",
  "resample.padding": "Value outside the image",
  "resample.invalidBox": "Enter the box center and size (greater than 0)",
  "resample.boxTooSmall": "The box is smaller than the spacing, so there is no output",
  "resample.boxOutside": "The box is outside the image, so nothing was saved",
  "resample.tooBig": "A side exceeds {{max}}, so the 3D viewer on this computer may not open it",
};
export default dict;
