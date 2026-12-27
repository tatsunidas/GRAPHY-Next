/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "vi." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "vi.menu": "Value inspector…",
  "vi.title": "Value inspector",
  "vi.tab.time": "Time curve",
  "vi.refresh": "Refresh",
  "vi.probePick": "Probe point",
  "vi.noProbe": "Place a Probe (point) first, then open this. If you move the point afterwards, press Refresh.",
  "vi.unsupportedAxis": "This series (frames stacked as the scroll axis) is not supported for the time curve.",
  "vi.loading": "Loading…",
  "vi.noValues": "No time point could be read at this point (no image, a different slice, or outside the image).",
  "vi.col.value": "Value",
  "vi.col.offPlane": "Off-plane [mm]",
  "vi.col.image": "Image",
  "vi.copyCsv": "Copy CSV",
  "vi.note": "Uncorrected pixel values (calibrated; SUV when SUV calibration is applied). Frame duration and decay are not corrected. A time point without the same slice shows no value.",
  "vi.noSpacing": "The slice spacing is unknown, so time points are not excluded by off-plane distance (check the off-plane column).",
};
export default dict;
