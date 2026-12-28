/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "curvedMpr." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "curvedMpr.title": "Curved MPR",
  "curvedMpr.loading": "Initializing Curved MPR…",
  "curvedMpr.noContext": "No Curved MPR target specified. Open from a 2D Viewer tile.",
  "curvedMpr.noSeries": "No series found.",
  "curvedMpr.needVolume": "Curved MPR requires a 3D volume (multiple slices).",
  "curvedMpr.error": "Failed to build Curved MPR",
  "curvedMpr.reference": "Reference (draw curve)",
  "curvedMpr.preview": "Curved MPR (preview)",
  "curvedMpr.hint": "Double-click to add a point · drag a point to move · right-click a point to remove",
  "curvedMpr.drawPrompt": "Double-click to place cut points along the structure.",
  "curvedMpr.pluginBanner": "Centerline specified by plugin \"{{name}}\" ({{n}} points)",
  "curvedMpr.pluginEdited": "edited",
  "curvedMpr.pluginReset": "Restore",
  "curvedMpr.outOfBounds": "{{m}} of {{n}} centerline points lie outside the volume (first: {{pos}} mm). The out-of-volume stretch is not real data.",
  "curvedMpr.pointCount": "Control points: {{n}}",
  "curvedMpr.dimUsed": "Using C{{c}} / T{{tt}}",
  "curvedMpr.needPoints": "Add at least 2 centerline points to preview.",
  "curvedMpr.previewInfo": "{{w}}×{{h}} px · {{px}} mm/px",
  "curvedMpr.secondAxis": "2nd axis",
  "curvedMpr.frame.FIXED_Z": "Fixed-Z (panoramic)",
  "curvedMpr.frame.ROTATION_MINIMIZING": "Rotation-min (CPR)",
  "curvedMpr.projection": "Projection",
  "curvedMpr.proj.CENTERLINE_ONLY": "Centerline",
  "curvedMpr.proj.AVERAGE": "Average",
  "curvedMpr.proj.MIP": "MIP",
  "curvedMpr.proj.MINIP": "MinIP",
  "curvedMpr.band": "Band ½-width",
  "curvedMpr.axisMin": "2nd min",
  "curvedMpr.axisMax": "2nd max",
  "curvedMpr.resetCurve": "Reset Curve",
  "curvedMpr.save": "Save to DB",
  "curvedMpr.saving": "Saving…",
  "curvedMpr.saved": "Saved. The new series is available in the main screen.",
  "curvedMpr.saveFailed": "Save failed",
  "curvedMpr.saveNeedResult": "Draw a curve first.",
};
export default dict;
