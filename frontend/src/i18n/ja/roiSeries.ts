/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "roiSeries." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "roiSeries.open.button": "複数シリーズの表…",
  "roiSeries.open.hint": "同じ ROI を、この患者のほかのシリーズの同じ場所に当てて表にする",
  "roiSeries.title": "複数シリーズの表",
  "roiSeries.rois": "1. 当てる ROI",
  "roiSeries.series": "2. 当てるシリーズ（この患者の検査）",
  "roiSeries.compare": "比較の列（任意）",
  "roiSeries.noCompare": "（比較しない）",
  "roiSeries.drawnAt": "元: {{series}} のスライス {{slice}}",
  "roiSeries.drawnSeries": "（ROI を描いたシリーズ）",
  "roiSeries.open": "開いている",
  "roiSeries.notShown": "未表示",
  "roiSeries.noSeries": "画像のシリーズがありません。",
  "roiSeries.selectAll": "すべて選ぶ",
  "roiSeries.selectNone": "すべて外す",
  "roiSeries.lead": "ROI は各シリーズの患者の同じ場所に当てます。元の ROI は増やしません。",
  "roiSeries.build": "表を作る",
  "roiSeries.back": "選び直す",
  "roiSeries.recompute": "作り直す",
  "roiSeries.progress": "読み込み中 {{done}} / {{total}}",
  "roiSeries.failed": "読み込めませんでした: {{error}}",
  "roiSeries.value": "表に出す値",
  "roiSeries.col.series": "シリーズ",
  "roiSeries.col.unit": "単位",
  "roiSeries.at": "スライス {{slice}} · {{mm}} mm",
  "roiSeries.refused": "当てられません: {{reason}}",
  "roiSeries.note": "各値の下の小さい字は、ROI を当てたスライスの番号と、元の ROI の面からの距離です。内外の判定と統計の式は画像の上の ROI 統計と同じで、値はシリーズの画素値（SUV への換算はしません）。面積は元の ROI の面積です。CSV は 1 行が「シリーズ × ROI」の 1 組で、当てられなかった組は理由を書き、数値の欄は空にします。",
  "roiSeries.notePadding": "余白の画素を除く設定は、この表には効きません。",
  "roiSeries.roiProblem.not-area": "面の ROI ではありません",
  "roiSeries.roiProblem.no-geometry": "患者座標が分からないため当てられません",
  "roiSeries.roiProblem.other-frame": "ほかの ROI と座標系が違います",
  "roiSeries.reason.frame-of-reference": "座標系（Frame of Reference）が ROI を描いたシリーズと違います。",
  "roiSeries.reason.no-geometry": "位置の情報がありません。",
  "roiSeries.reason.non-uniform-spacing": "スライスの間隔が一定ではありません。",
  "roiSeries.reason.load-failed": "読み込めませんでした。",
  "roiSeries.reason.outside-volume": "ROI が画像の範囲の外です。",
  "roiSeries.reason.partly-outside": "ROI が画像の範囲からはみ出します。",
  "roiSeries.reason.oblique-plane": "スライスの向きが ROI の面と違います。",
  "roiSeries.reason.no-voxels": "ROI の中に画素がありません。",
  "roiSeries.reason.no-values": "画素値がありません。",
};

export default dict;
