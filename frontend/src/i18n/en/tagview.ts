/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "tagview." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  // TagViewer (DICOM attribute dump, read-only)
  "tagview.tree.title": "Series / images",
  "tagview.tree.prev": "Previous {{count}}",
  "tagview.tree.next": "Next {{count}}",
  "tagview.discardEdit": "Move to another image? Unsaved edits will be discarded.",
  "tagview.title": "Tag Viewer (DICOM attributes)",
  "tagview.noImage": "No image is displayed. Select a series in the list first to show an image.",
  "tagview.search": "Search:",
  "tagview.search.placeholder": "Search tag / name / value…",
  "tagview.matches": "{{count}} matches",
  "tagview.rowCount": "{{count}} rows",
  "tagview.col.tag": "Tag",
  "tagview.col.name": "Name",
  "tagview.col.vr": "VR",
  "tagview.col.value": "Value",
};
export default dict;
