/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "filterLayer." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "filterLayer.menu": "フィルタ層を重ねる",
  "filterLayer.title": "フィルタ層を重ねる（色分け）",
  "filterLayer.note": "このスタディの「LoG r …」の派生シリーズを、選んだタイルに色を変えて最大 {{n}} 本重ねます。格子（位置・向き・画素間隔・行列・枚数）が元と一致するものだけ重ねられます。層は表示だけで保存しません。派生シリーズは表示用に 16 bit へ丸めてあるので、ROI の数値は「Radiomics 特徴量（ROI）」の表を使ってください。",
  "filterLayer.loading": "候補を調べています…",
  "filterLayer.none": "このスタディに、重ねられる「LoG r …」のシリーズがありません。先に 解析 ▸ フィルタ画像（LoG）… で作ってください。",
  "filterLayer.legend": "LoG r {{r}} mm（σ {{s}} mm）",
  "filterLayer.already": "重ね済み",
  "filterLayer.maxReached": "層は最大 {{n}} 本です。",
  "filterLayer.apply": "重ねる",
  "filterLayer.notLog": "LoG のフィルタ画像として読めません",
  "filterLayer.mismatch.missing": "元のシリーズか層に位置の情報が無く、格子を比べられません",
  "filterLayer.mismatch.size": "行列の大きさが元と違います（{{detail}}）",
  "filterLayer.mismatch.spacing": "画素間隔が元と違います（{{detail}}）",
  "filterLayer.mismatch.orientation": "画像の向きが元と違います",
  "filterLayer.mismatch.count": "枚数が元と違います（{{detail}}）",
  "filterLayer.mismatch.position": "スライスの位置が元とずれています（{{detail}}）",
  "filterLayer.threshold": "しきい値",
  "filterLayer.side.negative": "負の側（明るい構造）",
  "filterLayer.side.positive": "正の側",
  "filterLayer.sideHelp": "LoG の応答は、明るい構造で負になります（IBSI の定義のまま）。見せる側を選びます。しきい値以下の画素は透明で、下の画像がそのまま見えます。",
  "filterLayer.visible": "この層を表示する（外さずに隠せます）",
  "filterLayer.remove": "この層を外す",
};
export default dict;
