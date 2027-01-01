/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "volumeSpacing." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "volumeSpacing.dialog.title": "Enter the voxel size",
  "volumeSpacing.dialog.text": "This series has no pixel spacing (mm), so sections with the correct shape and length cannot be built as it is.",
  "volumeSpacing.dialog.col": "Horizontal (columns)",
  "volumeSpacing.dialog.row": "Vertical (rows)",
  "volumeSpacing.dialog.unit": "mm / pixel",
  "volumeSpacing.dialog.slice": "Slice spacing",
  "volumeSpacing.dialog.sliceUnit": "mm (from the image positions)",
  "volumeSpacing.dialog.note1": "The values are saved in the app for this series. You can change them later.",
  "volumeSpacing.dialog.note2": "The screen always shows “Size entered by hand”. Pixel values and the original images are not changed.",
  "volumeSpacing.dialog.cancel": "Cancel",
  "volumeSpacing.dialog.open": "Open",
  "volumeSpacing.banner": "Size entered by hand (horizontal {{col}}, vertical {{row}}, spacing {{slice}} mm)",
  "volumeSpacing.fix": "Change…",
  "volumeSpacing.saveFailed": "The size could not be saved. Check the connection and change it again. ({{error}})",
  "volumeSpacing.refuse.video": "Video cannot be shown in {{screen}}",
  "volumeSpacing.refuse.noPosition": "This series has no image position and orientation, so the order and direction of the slices cannot be decided and no sections can be built. Open a series that has position information.",
  "volumeSpacing.refuse.cancelled": "The series was not opened because no pixel spacing (mm) was entered. Open it again to enter the values.",
  "volumeSpacing.screen.section": "section views",
  "volumeSpacing.screen.viewer3d": "the 3D viewer",
  "volumeSpacing.screen.virtualEndo": "virtual endoscopy",
  "volumeSpacing.screen.registration": "registration",
  "volumeSpacing.refuse.noSpacing": "Sections cannot be built because the series has no pixel spacing (mm).",
  "volumeSpacing.screen.mpr": "MPR",
  "volumeSpacing.screen.slicer": "Slicer",
  "volumeSpacing.screen.curvedMpr": "Curved MPR",
};
export default dict;
