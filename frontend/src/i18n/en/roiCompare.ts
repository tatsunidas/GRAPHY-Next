/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// Keys starting with "roiCompare.". Keep the ja and en files of the same name in step.
const dict: Record<string, string> = {
  "roiCompare.title": "Compare two ROIs",
  "roiCompare.target": "Target A",
  "roiCompare.reference": "Reference B",
  "roiCompare.swap": "Swap",
  "roiCompare.ratio": "Ratio A ÷ B",
  "roiCompare.difference": "Difference A − B",
  "roiCompare.michelson": "Contrast (Michelson)",
  "roiCompare.weber": "Contrast (Weber)",
  "roiCompare.na": "n/a",
  "roiCompare.note": "A and B are the mean of each ROI (A: {{a}} / B: {{b}}). Copied and saved CSV include this comparison.",
  "roiCompare.warn.noValues": "Cannot compare: pixel value statistics are not available for one of the ROIs.",
  "roiCompare.warn.unitMismatch": "Cannot compare: the units differ.",
  "roiCompare.warn.referenceZero": "The reference mean is 0, so the ratio and Weber contrast cannot be calculated.",
  "roiCompare.warn.negative": "There are negative values, so the ratio and contrast may not read as a measure of size. Look at the difference.",
  "roiCompare.warn.negativeMichelson": "Michelson contrast is defined for non-negative values, so it is not shown when a value is negative.",
  "roiCompare.warn.sumZero": "A + B is 0, so Michelson contrast cannot be calculated.",
};

export default dict;
