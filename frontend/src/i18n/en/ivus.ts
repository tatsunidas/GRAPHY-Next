/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "ivus." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "ivus.open": "IVUS sync",
  "ivus.title": "IVUS / OCT to angiography sync",
  "ivus.accuracy": "⚠ The correspondence is an approximation of about ±{{mm}} mm (longitudinal vessel motion from the heartbeat is ignored). Do not use it alone to place stent edges.",
  "ivus.angioSeries": "Angiography series",
  "ivus.angioSeries.pick": "Select an angiography series",
  "ivus.pane.angio": "Angiography",
  "ivus.pane.tomo": "Cross-section (IVUS / OCT)",
  "ivus.path.placeStart": "Click the pullback start point (the initial transducer position).",
  "ivus.path.placeEnd": "Click the pullback end point.",
  "ivus.path.done": "Click along the path to jump the cross-section to that position.",
  "ivus.path.clear": "Redraw the path",
  "ivus.distance": "Pullback distance",
  "ivus.pullbackRate": "Pullback rate",
  "ivus.pullbackLength": "Pullback length",
  "ivus.pathLength": "Path length",
  "ivus.unavailable.noPullbackRate": "No pullback rate (IVUSPullbackRate), so distances cannot be derived. No default is substituted - that would produce numbers that are wrong for every other device.",
  "ivus.unavailable.noFrameRate": "The frame rate could not be read, so distances cannot be derived.",
  "ivus.unavailable.noTags": "The pullback tags could not be read.",
  "ivus.uncalibrated": "⚠ The angiogram is not spatially calibrated, so positions along the path cannot be given in mm.",
  "ivus.lengthMismatch": "⚠ The path is {{ratio}}x the pullback length. The path may have been drawn incorrectly (which one is right cannot be decided here).",
  "ivus.markerClamped": "The current position falls outside the path, so the marker is held at the end.",
};
export default dict;
