/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "filterImg." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "filterImg.menu": "Filtered image (LoG)",
  "filterImg.title": "Filtered image (LoG)",
  "filterImg.field.target": "Target series",
  "filterImg.valuesHint": "e.g. 2, 4, 6 or a sweep 1:3:0.5 (start:end:step). 0 means no filter and cannot be used",
  "filterImg.listLine": "r {{r}} mm → σ {{s}} mm",
  "filterImg.dim.2d": "2D (in-plane)",
  "filterImg.dim.3d": "3D (volume)",
  "filterImg.calibration.noneWarn": "No calibration (Bq/mL): the filtered values refer to the activity concentration and cannot be compared with SUV. The unit of the derived series is Bq/mL and the record says it is uncalibrated.",
  "filterImg.calibration.help": "PET is calibrated to SUV before the filter is applied, and the derived series has an SUV unit (SUVbw and so on). A series without the body weight, dose or times in its DICOM fails with the reason (no zero or default is filled in).",
  "filterImg.note": "The filter is applied to the whole image, and one series per scale is saved on the same grid as the source. Values are rounded to 16 bit for display, so use the \"Radiomics features (ROI)\" table for ROI numbers. LoG needs an isotropic grid: all 3 axes for 3D, the 2 in-plane axes for 2D.",
  "filterImg.run": "Create",
  "filterImg.running": "Creating…",
  "filterImg.cancelJob": "Cancel",
  "filterImg.progress": "Scale {{done}} / {{total}} (r {{r}} mm), {{seconds}} s",
  "filterImg.saved": "Saved {{n}} filtered series (opening the first one)",
  "filterImg.err.failed": "Could not create the filtered image.",
  "filterImg.err.zero": "0 means no filter. Enter values greater than 0.",
  "filterImg.err.truncate": "Truncation (× σ) must be between 1 and 10.",
};
export default dict;
