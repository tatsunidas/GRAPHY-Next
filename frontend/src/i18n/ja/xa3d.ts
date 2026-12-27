/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "xa3d." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  // 3D QCA（2 方向から 3D 中心線）。fw/angio-design.md §10.1 / §10.2 / A6a
  "xa3d.length": "3D 長さ",
  "xa3d.notRefined": "⚠ 角度を補正していません。アンカーが 3 点未満では補正が退化して掛けられません（2 点では必ず残差 0 になるため）。装置の角度誤差がそのまま形の歪みになります。",
  "xa3d.foreshortening": "見えている長さの割合（短縮）",
  // ── QVA（末梢・脳血管の定量解析。A5a / §9.1）───────────────────────
  "xa3d.percentDiameterStenosis": "直径狭窄率（3D）",
};
export default dict;
