/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "meshQuality." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "meshQuality.title": "Surface quality",
  "meshQuality.keep": "Keep triangles",
  "meshQuality.smoothing": "Smoothing",
  "meshQuality.smoothing.none": "None",
  "meshQuality.smoothing.standard": "Standard (15)",
  "meshQuality.smoothing.strong": "Strong (30)",
  "meshQuality.before": "Original",
  "meshQuality.after": "Result",
  "meshQuality.triangles": "Triangles",
  "meshQuality.area": "Surface area",
  "meshQuality.volume": "Volume",
  "meshQuality.short": "Could not reduce to the requested ratio (result: {{percent}} %). It stopped to keep the shape intact.",
  "meshQuality.note": "The shape changes. Thin walls and fine vessels may shrink or disappear. Measure on the original surface or the ROI.",
  "meshQuality.noValues": "The image-value coloring is not carried over; the new surface has a single color.",
  "meshQuality.compute": "Compute",
  "meshQuality.computing": "Computing {{pct}}%",
  "meshQuality.cancel": "Cancel",
  "meshQuality.add": "Add surface",
  "meshQuality.added": "Surface added.",
  "meshQuality.error.not-found": "The original surface no longer exists.",
  "meshQuality.error.not-mesh": "Not available for this object.",
  "meshQuality.error.busy": "Another computation is running.",
  "meshQuality.error.empty-surface": "No surface remained. Keep a larger ratio.",
  "meshQuality.error.failed": "Computation failed.",
};
export default dict;
