/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "volume." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "volume.tooFine": "The voxels are too fine (smallest {{voxel}} mm) to show in MPR / 3D (the renderer's minimum slab is {{min}} mm). Please use the 2D viewer.",
};
export default dict;
