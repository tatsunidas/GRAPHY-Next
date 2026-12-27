/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "export." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  // Export (DICOM interchange media)
  "export.title": "Export (DICOM)",
  "export.noSelection": "Select a study in the list first. Its patient becomes the export target.",
  "export.opt.portable": "Include 2D Viewer (portable)",
  "export.opt.portableHint": "DICOMDIR and README are included too",
  "export.opt.zip": "Pack into a ZIP",
  "export.opt.keyOnly": "Key images only (finalized and draft: {{n}})",
  "export.opt.keyOnly.ko": "Include the key object",
  "export.opt.keyOnly.none": "The checked studies have no key images (finalized or draft)",
  "export.opt.keyOnly.note": "While key images only is on, the series selection is ignored (only studies with key images are exported)",
  "export.opt.keyOnly.skipped": "{{n}} studies without key images are not exported",
  "export.opt.keyOnly.frameNote": "Key images that point to a specific frame are exported as the whole instance ({{n}})",
  "export.empty": "There is nothing to export",
  "export.pickDest": "Choose the destination folder.",
  "export.progress": "Exporting {{processed}} / {{total}}",
  "export.progressNoTotal": "Exporting {{processed}}",
  "export.cancel": "Cancel",
  "export.cancelling": "Cancelling… (the partial output will be deleted)",
  "export.done": "Export finished: {{path}}",
  "export.skipped": "{{count}} instance(s) were not exported because the file is missing or unreadable",
  "export.insideDbFolder": "You cannot export into the application's database folder. Choose another folder.",
  "export.cancelled": "Cancelled. The partial output was deleted.",
  "export.failed": "Export failed: {{error}}",
  "export.notify.title": "GRAPHY Export",
  "export.targetCount": "Target — studies: {{studies}} / series: {{count}}",
  "export.patients": "Patients: {{patients}} / studies: {{studies}}",
  "export.noChecked": "No study to export. Tick the checkbox at the left of the studies to export in the list (selecting a row alone does not make it a target; the select-all box covers only the page shown).",
  "export.run": "Export",
  "export.running": "Exporting…",
};
export default dict;
