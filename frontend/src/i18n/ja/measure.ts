/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "measure." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "measure.start": "3D 計測（ルーラー）",
  "measure.stop": "計測を終了",
  "measure.item": "ライン",
  "measure.hint1": "表面上の点をクリック（始点）。",
  "measure.hint2": "2 点目をクリックして計測。右クリックで取消。",
  "measure.miss": "カーソル下に表面なし — メッシュ/ROI をクリックしてください。",
  "measure.move": "計測ラインを移動",
  "measure.hint3": "クリックでライン追加。端点/ラインをドラッグして編集できます。",
};
export default dict;
