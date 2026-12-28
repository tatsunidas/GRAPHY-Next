/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "volume." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "volume.tooFine": "ボクセルが細かすぎるため（最小 {{voxel}} mm）、MPR・3D では表示できません（描画の最小の厚みは {{min}} mm）。2D で表示してください。",
};
export default dict;
