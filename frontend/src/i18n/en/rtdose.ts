/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
const dict: Record<string, string> = {
  "rtdose.title": "Dose",
  "rtdose.opacity": "Opacity",
  "rtdose.reference": "Reference dose",
  "rtdose.reference.max": " (grid maximum)",
  "rtdose.cutoff": "Cutoff",
  "rtdose.isodose": "Isodose",
  "rtdose.addLevel": "+ %",
  "rtdose.wash": "Color wash",
  "rtdose.remove": "Remove the dose overlay",
  "rtdose.relative": "relative",
  "rtdose.legend.reference": "100% = {{v}}",
  "rtdose.openAsOverlay": "RT Dose does not open on its own. Drop it onto the middle of an image such as CT to overlay it.",
  "rtdose.rtimageNoOverlay": "An RT Image has no patient coordinates, so it cannot be overlaid.",
  "rtdose.failed": "Could not load the dose.",
  "rtdose.notFound": "This series has no RT Dose.",
  "rtdose.ambiguous": "This series has more than one RT Dose.",
  "rtdose.units": "The dose units (DoseUnits) cannot be read, so the dose is not shown.",
  "rtdose.scaling": "DoseGridScaling is missing, so the dose is not shown.",
  "rtdose.frameOfReference": "The dose has no frame of reference, so it is not shown.",
  "rtdose.size": "The dose grid size is invalid, so the dose is not shown.",
  "rtdose.orientation": "The dose ImageOrientationPatient is invalid, so the dose is not shown.",
  "rtdose.geometry": "Position information of the dose is incomplete, so it is not shown.",
  "rtdose.pixels": "The dose pixels cannot be read, so the dose is not shown.",
  "rtdose.frameOffsets": "The dose frame positions cannot be read, so the dose is not shown.",
  "rtdose.frameOffsetsAbsolute": "This form of frame positions (not starting at 0) is not supported.",
  "rtdose.unevenFrames": "The dose frames are unevenly spaced, so the dose is not shown.",
  "rtdose.frameOfReferenceMismatch": "The dose and the background have different frames of reference and cannot be overlaid.",
  "rtdose.noGeometry": "The background image has no position information, so the dose cannot be overlaid.",
};
export default dict;
