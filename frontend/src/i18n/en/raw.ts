/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "raw." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "raw.section": "Raw data (pixel array without a header; converted to DICOM on import)",
  "raw.pick": "Choose raw files",
  "raw.size": "Width / height / slices / phases",
  "raw.size.help": "Pixels are assumed to be stored with x (width) fastest, then y, slices and phases.",
  "raw.width": "Width",
  "raw.height": "Height",
  "raw.slices": "Slices",
  "raw.phases": "Phases",
  "raw.type": "Type / byte order",
  "raw.order.little": "Little endian",
  "raw.order.big": "Big endian",
  "raw.offset": "Header bytes to skip",
  "raw.spacing": "Pixel spacing x / y / z (mm)",
  "raw.orientation": "Slice orientation",
  "raw.orientation.axial": "Axial",
  "raw.orientation.coronal": "Coronal",
  "raw.orientation.sagittal": "Sagittal",
  "raw.size.compare": "needs {{required}} bytes / file {{file}} bytes",
  "raw.size.exact": "✓ matches",
  "raw.size.short": "— {{missing}} bytes of pixels are missing. Check the size, type and header bytes.",
  "raw.size.trailing": "— {{extra}} bytes would be left unread. Check that the size, type and header bytes are right.",
  "raw.size.invalid": "Width, height, slices and phases must be integers of 1 or more, and header bytes an integer of 0 or more.",
  "raw.spacing.invalid": "Pixel spacing must be a positive number.",
  "raw.warn.geometry": "⚠ Orientation and position are the values you entered, not information from the source data (this is recorded in the imported images).",
  "raw.result": "Converted {{files}} raw file(s) and imported {{instances}} images.",
  "raw.preview": "Show the middle slice",
  "raw.preview.caption": "{{name}}, slice {{slice}} (gray scale: {{min}} to {{max}}). If the pattern looks scrambled, check the type, byte order and width.",
};
export default dict;
