/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "cutseg." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "cutseg.save": "Save as DICOM SEG…",
  "cutseg.title": "Saved cuts (SEG)",
  "cutseg.none": "This study has no SEG.",
  "cutseg.refresh": "Refresh",
  "cutseg.apply": "Apply",
  "cutseg.cancel": "Cancel",
  "cutseg.progress": "Building SEG {{pct}}%",
  "cutseg.noCuts": "Nothing has been cut, so there is nothing to save.",
  "cutseg.saved": "Saved ({{fg}} voxels cut, {{n}} slices). A new \"3D Cut\" series was added to the same study.",
  "cutseg.fail.empty": "The cut region is empty (an empty SEG is not created).",
  "cutseg.fail.noReference": "The source series' position data could not be read, so it was not saved.",
  "cutseg.fail.mismatch": "The volume grid does not match the source series, so nothing was saved (to avoid saving at the wrong place): {{d}}",
  "cutseg.fail.noSpacing": "The source series has no record of the pixel size (pixel spacing), so it was not saved.",
  "cutseg.fail.failed": "Saving failed.",
  "cutseg.fail.cancelled": "Cancelled (nothing was saved).",
  "cutseg.applyFail.multi": "A SEG whose cut segment cannot be decided is not applied.",
  "cutseg.applyFail.grid": "The in-plane size differs from this volume, so it was not applied.",
  "cutseg.applyFail.placement": "It cannot be placed on this volume, so it was not applied.",
  "cutseg.applyFail.outside": "{{d}} frame(s) refer to slices that are not in this volume, so nothing was applied (to avoid a partial cut).",
  "cutseg.applyFail.empty": "The SEG has no foreground.",
  "cutseg.applyFail.failed": "Applying failed.",
  "cutseg.unsupported": "Saving and applying SEG is not available for concatenated or resampled volumes.",
  "cutseg.note": "A record of a display-only cut (not for diagnostic use). The source images and series are not changed.",
  "cutseg.confirm.title": "An external AI asked to save the cut",
  "cutseg.confirm.body": "Save {{n}} cut(s), {{ml}} mL, as a new series (DICOM SEG \"3D Cut\") in the same study. The source images are not changed.",
  "cutseg.confirm.save": "Save",
  "cutseg.confirm.decline": "Cancel",
};
export default dict;
