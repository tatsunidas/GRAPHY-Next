/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "rtdose." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "rtdose.title": "線量",
  "rtdose.opacity": "不透明度",
  "rtdose.reference": "基準線量",
  "rtdose.reference.max": "（格子の最大）",
  "rtdose.cutoff": "下限",
  "rtdose.isodose": "等線量線",
  "rtdose.addLevel": "＋ %",
  "rtdose.wash": "色の重ね",
  "rtdose.remove": "線量の重ね合わせを外す",
  "rtdose.relative": "相対値",
  "rtdose.legend.reference": "基準 100% = {{v}}",
  "rtdose.openAsOverlay": "線量（RT Dose）は単独では開きません。CT などの画像の中央へドロップして重ねてください。",
  "rtdose.rtimageNoOverlay": "RT Image は患者座標の無い画像なので、重ね合わせできません。",
  "rtdose.failed": "線量を読み込めませんでした。",
  "rtdose.notFound": "このシリーズに RT Dose がありません。",
  "rtdose.ambiguous": "このシリーズには RT Dose が複数あります。",
  "rtdose.units": "線量の単位（DoseUnits）が読み取れないため、表示しません。",
  "rtdose.scaling": "線量の倍率（DoseGridScaling）がないため、表示しません。",
  "rtdose.frameOfReference": "線量に基準座標系がないため、表示しません。",
  "rtdose.size": "線量の格子の大きさが正しくないため、表示しません。",
  "rtdose.orientation": "線量の向き（ImageOrientationPatient）が正しくないため、表示しません。",
  "rtdose.geometry": "線量の位置の情報が足りないため、表示しません。",
  "rtdose.pixels": "線量の画素を読み取れないため、表示しません。",
  "rtdose.frameOffsets": "線量のフレーム位置が読み取れないため、表示しません。",
  "rtdose.frameOffsetsAbsolute": "線量のフレーム位置の書き方（先頭が 0 でない）に対応していません。",
  "rtdose.unevenFrames": "線量のフレーム間隔がそろっていないため、表示しません。",
  "rtdose.frameOfReferenceMismatch": "線量と背景の基準座標系が違うため、重ねられません。",
  "rtdose.noGeometry": "背景の画像に位置の情報がないため、線量を重ねられません。",
};
export default dict;
