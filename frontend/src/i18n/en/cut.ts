/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "cut." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "cut.title": "3D Cut",
  "cut.mode.inside": "Cut inside",
  "cut.mode.inside.hint": "Remove everything projected inside the lasso (along the view).",
  "cut.mode.outside": "Keep inside",
  "cut.mode.outside.hint": "Keep only what is inside the lasso; remove the rest.",
  "cut.done": "Done",
  "cut.hint": "Drag to draw a lasso. Exit cut to rotate the view.",
  "cut.busy": "Cutting…",
  "cut.removed": "{{n}} voxels removed",
  "cut.none": "Nothing to cut (lasso enclosed no voxels)",
  "cut.failed": "Cut failed",
};
export default dict;
