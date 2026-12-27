/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "slicer." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "slicer.loading": "Initializing Slicer…",
  "slicer.base": "Base plane",
  "slicer.recon": "Oblique plane (preview)",
  "slicer.noContext": "No Slicer target specified. Select a study/series in the main screen.",
  "slicer.noSeries": "No series found.",
  "slicer.needVolume": "Slicer requires a 3D volume (multiple slices).",
  "slicer.error": "Failed to build Slicer",
  "slicer.lineHint": "Drag the cut line to move; drag an endpoint to rotate.",
  "slicer.previewApprox": "Preview is AVERAGE approx (exact on generate)",
  "slicer.fovW": "FOV W",
  "slicer.fovH": "FOV H",
  "slicer.thickness": "Thickness",
  "slicer.gap": "Gap",
  "slicer.numSlices": "Slices",
  "slicer.reconMode": "Recon",
  "slicer.generate": "Reconstruct",
  "slicer.save": "Save",
  "slicer.saveTodo": "DICOM save will be supported in the next phase (P3).",
  "slicer.generated": "Generated: {{n}} slices / {{rows}}×{{cols}}",
  "slicer.refPlane": "Ref plane",
  "slicer.reconstructing": "Reconstructing",
  "slicer.handleHint": "Center handle = move / corner handles = rotate",
  "slicer.rotation": "Rotation (XYZ)",
  "slicer.centerVox": "Center (IJK)",
  "slicer.reverse": "Reverse slice order",
  "slicer.saving": "Saving…",
  "slicer.saved": "Saved ({{n}} slices). The new series is available in the main screen.",
  "slicer.saveFailed": "Save failed",
  "slicer.saveNeedGen": "Run Reconstruct first.",
};
export default dict;
