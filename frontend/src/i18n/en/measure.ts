/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "measure." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "measure.start": "3D Measure (ruler)",
  "measure.stop": "Stop measuring",
  "measure.item": "Line",
  "measure.hint1": "Click a point on a surface (start).",
  "measure.hint2": "Click the second point to measure. Right-click to cancel.",
  "measure.miss": "No surface under cursor — click on a mesh or ROI.",
  "measure.move": "Move measurement",
  "measure.hint3": "Click to add a line, or drag an endpoint/line to edit.",
};
export default dict;
