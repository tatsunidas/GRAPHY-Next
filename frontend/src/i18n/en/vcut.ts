/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "vcut." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "vcut.roiNotExported": "{{n}} ROI-based cut(s) are not included in the file.",
  "vcut.title": "Cut (volume)",
  "vcut.start": "✂ Lasso cut",
  "vcut.reset": "Restore all",
  "vcut.barTitle": "Cut the volume",
  "vcut.hint": "Drag a lasso and release to cut all the way through the view direction. Press Done to rotate.",
  "vcut.progress": "Working {{pct}}%",
  "vcut.removed": "Removed {{n}} voxels",
  "vcut.count": "{{n}} cut(s), {{ml}} mL",
  "vcut.modeOnly": "The lasso is available in VR, MIP and MinIP.",
  "vcut.note": "Display only; the source images are unchanged. Slab averages drop by the removed part, and some opacity settings give the removed area a colour.",
  "vcut.export": "Export",
  "vcut.import": "Import",
  "vcut.badFile": "Could not read the file: it is not a 3D cut file, or it is damaged.",
  "vcut.alignAsk": "These cuts were made on a different volume. Choose how to place them (no scaling or rotation).",
  "vcut.alignCenter": "Match the volume centres",
  "vcut.alignPatient": "Keep patient coordinates",
  "vcut.apply": "Apply",
  "vcut.cancel": "Cancel",
  "vcut.boneNotExported": "{{n}} bone removal(s) are not included in the file.",
};
export default dict;
