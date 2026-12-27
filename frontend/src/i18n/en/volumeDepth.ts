/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "volumeDepth." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "volumeDepth.missing": "Interpolated {{n}} missing slice(s)",
  "volumeDepth.missingHint": "Some slices are missing from this series. The gaps are filled by linear interpolation along depth between neighbouring slices to make an evenly spaced volume. Interpolated planes do not exist as images. ROIs are placed on original slices only, and measurements (such as volume) come from the original slices.",
  "volumeDepth.irregular": "Interpolated irregular spacing (orig. {{from}} → {{to}} slices, {{spacing}} mm)",
  "volumeDepth.irregularHint": "Slice spacing in this series is irregular. An evenly spaced grid at the smallest spacing is rebuilt with linear interpolation along depth. Interpolated planes do not exist as images. ROIs are placed on original slices only, and measurements (such as volume) come from the original slices.",
  "volumeDepth.sbs": "Spacing from SpacingBetweenSlices",
  "volumeDepth.sbsHint": "Spacing could not be derived from slice positions (IPP), so the SpacingBetweenSlices tag (centre-to-centre distance) is used.",
  "volumeDepth.thickness": "Spacing estimated from slice thickness",
  "volumeDepth.thicknessHint": "Neither slice positions (IPP) nor SpacingBetweenSlices are available, so slice thickness is taken as the spacing (an estimate that assumes no gaps or overlaps). Depth values in mm and mL are estimates.",
  "volumeDepth.unknown": "Spacing unknown (mm not shown)",
  "volumeDepth.unknownHint": "There is no information about slice spacing, so slices are drawn 1 mm apart. Depth in mm and mL are not shown.",
  "volumeDepth.duplicates": "Some slices share the same position, so a volume cannot be built. Check whether phases or series are mixed.",
};
export default dict;
