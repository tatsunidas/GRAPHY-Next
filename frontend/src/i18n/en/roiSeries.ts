/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// Keys starting with "roiSeries.". Keep the ja and en files of the same name in step.
const dict: Record<string, string> = {
  "roiSeries.open.button": "Multi-series table…",
  "roiSeries.open.hint": "Apply the same ROIs at the same place in other series of this patient and make a table",
  "roiSeries.title": "Multi-series table",
  "roiSeries.rois": "1. ROIs to apply",
  "roiSeries.series": "2. Series to apply to (studies of this patient)",
  "roiSeries.compare": "Comparison columns (optional)",
  "roiSeries.noCompare": "(no comparison)",
  "roiSeries.drawnAt": "drawn on slice {{slice}} of {{series}}",
  "roiSeries.drawnSeries": "(series the ROIs were drawn on)",
  "roiSeries.open": "open",
  "roiSeries.notShown": "not shown",
  "roiSeries.noSeries": "There are no image series.",
  "roiSeries.selectAll": "Select all",
  "roiSeries.selectNone": "Clear all",
  "roiSeries.lead": "ROIs are applied at the same patient position in each series. The original ROIs are not copied.",
  "roiSeries.build": "Make table",
  "roiSeries.back": "Back",
  "roiSeries.recompute": "Recalculate",
  "roiSeries.progress": "Loading {{done}} / {{total}}",
  "roiSeries.failed": "Could not load: {{error}}",
  "roiSeries.value": "Value shown",
  "roiSeries.col.series": "Series",
  "roiSeries.col.unit": "Unit",
  "roiSeries.at": "slice {{slice}} · {{mm}} mm",
  "roiSeries.refused": "Not applied: {{reason}}",
  "roiSeries.note": "The small text under each value is the slice the ROI was applied to and its distance from the plane of the original ROI. The inside test and statistics are the same as the ROI statistics on the image; values are the series pixel values (no SUV conversion). Area is the area of the original ROI. The CSV has one row per series × ROI; pairs that could not be applied show the reason and leave the numbers empty.",
  "roiSeries.notePadding": "The setting that excludes padding pixels does not apply to this table.",
  "roiSeries.roiProblem.not-area": "not an area ROI",
  "roiSeries.roiProblem.no-geometry": "no patient coordinates, cannot be applied",
  "roiSeries.roiProblem.other-frame": "frame of reference differs from the other ROIs",
  "roiSeries.reason.frame-of-reference": "The frame of reference differs from the series the ROIs were drawn on.",
  "roiSeries.reason.no-geometry": "There is no position information.",
  "roiSeries.reason.non-uniform-spacing": "The slice spacing is not uniform.",
  "roiSeries.reason.load-failed": "The series could not be loaded.",
  "roiSeries.reason.outside-volume": "The ROI is outside the image.",
  "roiSeries.reason.partly-outside": "The ROI extends beyond the image.",
  "roiSeries.reason.oblique-plane": "The slice orientation differs from the plane of the ROI.",
  "roiSeries.reason.no-voxels": "There are no pixels inside the ROI.",
  "roiSeries.reason.no-values": "There are no pixel values.",
};

export default dict;
