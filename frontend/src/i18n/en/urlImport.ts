/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "urlImport." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "urlImport.action": "Import from URL…",
  "urlImport.title": "Import from URL",
  "urlImport.help": "An http / https URL. DICOM is imported directly; NIfTI, images, PDF and video continue in the Non-DICOM Import dialog. ZIP files cannot be imported.",
  "urlImport.start": "Import",
  "urlImport.cancel": "Cancel",
  "urlImport.state.QUEUED": "Queued",
  "urlImport.state.DOWNLOADING": "Downloading",
  "urlImport.state.IMPORTING": "Importing",
  "urlImport.state.DONE": "Done",
  "urlImport.state.FAILED": "Failed",
  "urlImport.state.CANCELLED": "Cancelled",
};
export default dict;
