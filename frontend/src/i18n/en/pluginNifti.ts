/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "pluginNifti." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "pluginNifti.title": "Import NIfTI (requested by a plugin)",
  "pluginNifti.source": "Source file",
  "pluginNifti.patient": "Patient",
  "pluginNifti.shape": "Image (columns × rows × slices)",
  "pluginNifti.phases": ", {{n}} frames (4D)",
  "pluginNifti.note": "The NIfTI made by the plugin will be converted to DICOM and imported into the store. The shape is what the host read from the file header.",
  "pluginNifti.geometrySynthesized": "This file has no orientation. The host synthesizes one on import, so the position and orientation in patient coordinates are not guaranteed.",
  "pluginNifti.ok": "Import",
};
export default dict;
