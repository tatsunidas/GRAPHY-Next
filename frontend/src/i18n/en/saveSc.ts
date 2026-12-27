/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "saveSc." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "saveSc.menu": "Save view as DICOM (SC)",
  "saveSc.title": "Save as Secondary Capture",
  "saveSc.includeRoi": "Include ROIs and measurements ({{n}})",
  "saveSc.description": "Series description",
  "saveSc.paintNote": "Painted ROIs are part of the image (hide them in the ROI manager first to leave them out).",
  "saveSc.includeText": "Include corner text",
  "saveSc.includeOrient": "Include orientation letters and scale bar",
  "saveSc.includeColorbar": "Include color bar",
  "saveSc.textWarn": "Patient information stays in the image as pixels. Anonymization cannot remove it.",
  "saveSc.requester": "Requested by an external AI client ({{client}}). Check the content and press Save if it looks right.",
  "saveSc.rendering": "Rendering the image…",
  "saveSc.dest.autoSend": "Saving will also send it to {{ae}} (auto-send is on).",
  "saveSc.dest.web": "It will be stored on the PACS.",
  "saveSc.dest.unknown": "Could not check the sending settings. Saving may also send it elsewhere.",
  "saveSc.save": "Save",
  "saveSc.saving": "Saving…",
  "saveSc.done": "Saved as series #{{n}}.",
  "saveSc.failed": "Could not save: {{msg}}",
  "saveSc.roiFailed": "Could not draw the ROIs on the image. Save without ROIs, or close and reopen.",
  "saveSc.pickTile": "Click the tile (its image or header) you want to save.",
  "saveSc.video": "Video cannot be saved as SC.",
  "saveSc.captureFailed": "Could not capture the image of this tile.",
};
export default dict;
