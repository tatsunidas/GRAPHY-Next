/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "regvolume." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "regvolume.shifted": "The slices are shifted within the image plane by uneven amounts, so this series cannot be used here. Positions and volumes would be wrong.",
  "regvolume.nonUniform": "Slice spacing is not even ({{kind}}; {{min}}–{{max}} mm), so this series cannot be used here. Positions and volumes would be wrong.",
};
export default dict;
