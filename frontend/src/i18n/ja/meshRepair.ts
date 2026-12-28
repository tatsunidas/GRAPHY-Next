/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "meshRepair." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "meshRepair.title": "メッシュ修復 / 検証",
  "meshRepair.validate": "検証",
  "meshRepair.repair": "修復 → 新規メッシュ",
  "meshRepair.tolerance": "溶接許容",
  "meshRepair.points": "頂点数",
  "meshRepair.triangles": "三角形数",
  "meshRepair.weldable": "溶接可能な頂点",
  "meshRepair.dupVerts": "座標一致の頂点グループ",
  "meshRepair.degenerate": "退化三角形",
  "meshRepair.zeroArea": "面積 0 の三角形（穴を開けないため残す）",
  "meshRepair.dupTris": "重複三角形",
  "meshRepair.boundary": "境界エッジ（穴）",
  "meshRepair.nonManifold": "非多様体エッジ",
  "meshRepair.unref": "非参照頂点",
  "meshRepair.closed": "閉曲面",
  "meshRepair.manifold": "多様体",
  "meshRepair.yes": "はい",
  "meshRepair.no": "いいえ",
  "meshRepair.repaired": "修復: 頂点 {{v}}・三角形 {{tri}} を除去（新規メッシュとして追加）",
  "meshRepair.repairFailed": "修復に失敗しました",
  "meshRepair.noMesh": "メッシュが選択されていません",
  "meshRepair.working": "処理中…",
  "meshRepair.error": "エラー",
};
export default dict;
