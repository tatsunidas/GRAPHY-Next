/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "volumeSpacing." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "volumeSpacing.dialog.title": "ボクセルの大きさを入力してください",
  "volumeSpacing.dialog.text": "このシリーズには画素の間隔（mm）が書かれていないため、そのままでは正しい形と長さの断面を作れません。",
  "volumeSpacing.dialog.col": "横（列方向）",
  "volumeSpacing.dialog.row": "縦（行方向）",
  "volumeSpacing.dialog.unit": "mm／画素",
  "volumeSpacing.dialog.slice": "スライス間隔",
  "volumeSpacing.dialog.sliceUnit": "mm（位置の情報から）",
  "volumeSpacing.dialog.note1": "入力した値は、このシリーズの値としてアプリに保存します。後から直せます。",
  "volumeSpacing.dialog.note2": "画面には「寸法は手入力」と常に出ます。画素の値と元の画像は変わりません。",
  "volumeSpacing.dialog.cancel": "やめる",
  "volumeSpacing.dialog.open": "開く",
  "volumeSpacing.banner": "寸法は手入力（横 {{col}}・縦 {{row}}・間隔 {{slice}} mm）",
  "volumeSpacing.fix": "直す…",
  "volumeSpacing.saveFailed": "寸法を保存できませんでした。接続を確かめて、もう一度直してください。（{{error}}）",
  "volumeSpacing.refuse.video": "動画は {{screen}} で表示できません",
  "volumeSpacing.refuse.noPosition": "このシリーズには画像の位置と向きの情報が書かれていないため、スライスの順番と向きを決められず、断面を作れません。位置の情報を持つシリーズを開いてください。",
  "volumeSpacing.refuse.cancelled": "画素の間隔（mm）が入力されていないため、開きませんでした。もう一度開くと入力できます。",
  "volumeSpacing.screen.section": "断面表示",
  "volumeSpacing.screen.viewer3d": "3D ビューア",
  "volumeSpacing.screen.virtualEndo": "仮想内視鏡",
  "volumeSpacing.screen.registration": "位置合わせ",
  "volumeSpacing.refuse.noSpacing": "画素の間隔（mm）が書かれていないため、断面を作れません。",
  "volumeSpacing.screen.mpr": "MPR",
  "volumeSpacing.screen.slicer": "Slicer",
  "volumeSpacing.screen.curvedMpr": "Curved MPR",
};
export default dict;
