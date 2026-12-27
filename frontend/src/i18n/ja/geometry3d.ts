/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "geometry3d." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "geometry3d.title": "3D 幾何",
  "geometry3d.noContext": "表示するものがありません。3D QCA の結果から「3D ビューアで開く」を押してください。",
  "geometry3d.empty": "中心線の点が足りません。",
  "geometry3d.resetCamera": "全体を表示",
  "geometry3d.caveatCt": "CT: マスクの幾何から測った径です。マスクの作り方（プラグイン）に依存し、ボクセル間隔より細い血管は測れません。研究用です。",
  "geometry3d.caveat": "ボリュームを持たない表示です（XA には元となるボリュームがありません）。形は正しく出ますが、患者座標系での向きは復元できません — 方向 A を基準に固定するため、その角度誤差はモデル全体の姿勢誤差として残ります。",
  "geometry3d.profile.title": "径プロファイル",
  "geometry3d.profile.segment": "区間",
  "geometry3d.profile.min": "最小径 {{d}} mm（弧長 {{s}} mm）",
  "geometry3d.profile.at": "弧長 {{s}} mm: {{d}}",
  "geometry3d.profile.unmeasured": "測れていません",
  "geometry3d.profile.none": "この区間に測れた点がありません。",
  "geometry3d.profile.uncalibrated": "径は校正されていません（mm の値ではないため、プロファイルは出しません）。",
  "geometry3d.profile.axisArc": "弧長 [mm]",
  "geometry3d.profile.axisDiameter": "径 [mm]",
};
export default dict;
