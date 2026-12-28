/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "refPoint." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "refPoint.start": "Place markers",
  "refPoint.stop": "Stop placing",
  "refPoint.hint": "Click a surface to add a marker. Click a marker to move the 2D view there.",
  "refPoint.no2d": "Open this series in the 2D viewer to use markers.",
  "refPoint.noSpace": "Markers are unavailable: the patient coordinate system of this volume is unknown, or it joins several series.",
  "refPoint.vrOnly": "Markers can be placed in VR display only (existing markers can still be clicked).",
  "refPoint.rotatedObject": "This object was added after rotating, so it is not aligned with the volume. Cannot place here.",
  "refPoint.rename": "Rename",
  "refPoint.delete": "Delete",
  "refPoint.fail.series-not-open": "Open this series (same channel and time point) in the 2D viewer.",
  "refPoint.fail.blocked": "Cannot add while the 2D view shows a thick or reformatted image. Return to the original slices.",
  "refPoint.fail.outOfRange": "Outside the slice range shown in 2D.",
  "refPoint.fail.forMismatch": "Cannot add: the 2D coordinate system does not match.",
  "refPoint.fail.failed": "Could not add the marker.",
};
export default dict;
