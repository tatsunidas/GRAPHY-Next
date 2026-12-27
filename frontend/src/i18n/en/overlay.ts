/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "overlay." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "overlay.help": "Set up to 5 attributes per corner by DICOM tag (e.g. 00100010, or AGE). The tag name fills in automatically. Each value is truncated to {{max}} chars. Missing attributes are hidden. An item can have a label (up to {{label}} chars), shown as \"label: value\". A modality-specific setting replaces all four corners for images of that modality.",
  "overlay.fontSize": "Font size (all corners)",
  "overlay.fontSize.help": "Size of the four-corner text on the image (8–32 px). Empty uses the default 12 px.",
  "overlay.target": "Applies to",
  "overlay.target.common": "Common (default)",
  "overlay.target.other": "Other…",
  "overlay.modalityEnable": "Use a {{modality}}-specific setting",
  "overlay.customized": "Modality-specific settings: {{list}}",
  "overlay.label": "Label",
  "overlay.tagPick": "Search and pick a tag",
  "overlay.tagSearch.title": "Search tags (DICOM standard dictionary)",
  "overlay.tagSearch.placeholder": "Name or number (e.g. kvp, 0018,0060)",
  "overlay.tagSearch.count": "{{total}} found",
  "overlay.tagSearch.more": "Showing the first {{shown}} of {{total}}. Narrow your search",
  "overlay.tagSearch.none": "No matching tag",
  "overlay.tagSearch.error": "Could not load the dictionary. You can still type a tag number",
  "overlay.tagSearch.age": "(age computed from birth date and study date)",
  "overlay.tagSearch.close": "Close",
  "overlay.corner.tl": "Top-left",
  "overlay.corner.tr": "Top-right",
  "overlay.corner.bl": "Bottom-left",
  "overlay.corner.br": "Bottom-right",
  "overlay.reset": "Reset to default",
};
export default dict;
