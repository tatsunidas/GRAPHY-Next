/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "levelset." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "levelset.title": "Level Sets（Fast Marching）",
  "levelset.seed": "シード（制御点）",
  "levelset.seedValue": "信号値",
  "levelset.greyValueThreshold": "Grey value threshold（輝度差の許容）",
  "levelset.distanceThreshold": "Distance threshold（最大到達距離, px）",
  "levelset.status": "状態",
  "levelset.statusRunning": "計算中…",
  "levelset.statusError": "エラー",
  "levelset.statusNoInit": "初期輪郭なし",
  "levelset.commit": "確定",
  "levelset.cancel": "キャンセル",
  "levelset.useFastMarching": "Use Fast Marching",
  "levelset.useLevelSets": "Use Level Sets",
  "levelset.method": "Method",
  "levelset.methodActiveContours": "Active Contours",
  "levelset.methodGAC": "Geodesic Active Contours",
  "levelset.notAllUsed": "(Not all parameters used in all methods)",
  "levelset.advection": "Advection",
  "levelset.propagation": "Propagation",
  "levelset.gacOnly": "(GACのみ)",
  "levelset.acOnly": "(Active Contoursのみ)",
  "levelset.edgeSigma": "Edge Sigma（独自追加）",
  "levelset.curvature": "Curvature",
  "levelset.grayscaleTolerance": "Grayscale tolerance",
  "levelset.convergence": "Convergence",
  "levelset.narrowBand": "Narrow band (px, 独自追加)",
  "levelset.regionExpandsTo": "Region expands to",
  "levelset.expandOutside": "outside",
  "levelset.expandInside": "inside",
  "levelset.iterations": "反復数",
};
export default dict;
