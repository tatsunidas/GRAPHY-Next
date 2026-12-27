/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "xa3d." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  // 3D QCA (3D vessel reconstruction from two views). fw/angio-design.md 10.1 / 10.2 / A6a
  "xa3d.length": "3D length",
  "xa3d.notRefined": "Angles were NOT corrected. With fewer than three anchors the correction is degenerate (two anchors always give zero residual), so any positioner angle error shows up directly as shape distortion.",
  "xa3d.foreshortening": "Visible length fraction (foreshortening)",
  // ── QVA (peripheral / cerebral quantitative analysis; A5a / §9.1) ──
  "xa3d.percentDiameterStenosis": "Percent diameter stenosis (3D)",
};
export default dict;
