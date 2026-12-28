/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "nifti." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "nifti.warn.analyze": "⚠ ANALYZE 7.5 has no patient coordinates, so the orientation was synthesized as axial. The displayed orientation is not that of the source data (in-plane and slice spacing are correct; the orient field is not used because software interprets it differently).",
  "nifti.section": "NIfTI (converted to DICOM on import)",
  "nifti.modality": "Modality",
  "nifti.unit": "Value unit",
  "nifti.unit.none": "No units",
  "nifti.unit.suv": "SUV (body weight)",
  "nifti.unit.bqml": "Bq/ml",
  "nifti.unit.mm2s": "mm²/s (ADC etc.)",
  "nifti.unit.ms": "ms (T1, T2 etc.)",
  "nifti.unit.hu": "HU",
  "nifti.unit.other": "Other (UCUM)",
  "nifti.unit.otherPlaceholder": "e.g. 10*-3.mm2/s",
  "nifti.unit.invalid": "Enter the value unit (UCUM, up to 16 characters, no backslash).",
  "nifti.metadata": "Sidecar JSON",
  "nifti.metadata.pick": "Choose JSON",
  "nifti.metadata.none": "(none)",
  "nifti.phases": "phases",
  "nifti.result": "Converted {{files}} NIfTI file(s) and imported {{instances}} instance(s) ({{metadata}} attributes from JSON).",
  "nifti.warn.synthesized": "⚠ This file has no patient coordinates (qform/sform), so the orientation was synthesized as axial. The displayed orientation is NOT the source orientation (in-plane and slice spacing are correct).",
  "nifti.warn.spacing": "The affine carries no voxel size, so spacing was taken from pixdim ({{detail}}). Check this before any volume or thickness analysis.",
};
export default dict;
