/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "pluginMicroscopy." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "pluginMicroscopy.title": "Import microscopy images (requested by a plugin)",
  "pluginMicroscopy.source": "Source file",
  "pluginMicroscopy.patient": "Patient",
  "pluginMicroscopy.channels": "Channels (one series per channel)",
  "pluginMicroscopy.frames": "Frames (total)",
  "pluginMicroscopy.note": "Saved as 32-bit confocal microscopy (CFM) images, which is outside the DICOM standard (8-bit only); other systems may not accept them.",
  "pluginMicroscopy.ok": "Import",
};
export default dict;
