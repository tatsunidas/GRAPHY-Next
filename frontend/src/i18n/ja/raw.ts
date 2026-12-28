/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "raw." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "raw.section": "Raw データ（ヘッダの無い画素配列。DICOM へ変換して取り込み）",
  "raw.pick": "Raw ファイルを選ぶ",
  "raw.size": "幅・高さ・枚数・時相",
  "raw.size.help": "画素は x（幅）が最も速く、次に y・枚数・時相の順に並んでいる前提です。",
  "raw.width": "幅",
  "raw.height": "高さ",
  "raw.slices": "枚数",
  "raw.phases": "時相",
  "raw.type": "型・バイト順",
  "raw.order.little": "リトルエンディアン",
  "raw.order.big": "ビッグエンディアン",
  "raw.offset": "先頭の読み飛ばし（バイト）",
  "raw.spacing": "画素間隔 x・y・z（mm）",
  "raw.orientation": "断面の向き",
  "raw.orientation.axial": "軸位",
  "raw.orientation.coronal": "冠状",
  "raw.orientation.sagittal": "矢状",
  "raw.size.compare": "必要 {{required}} バイト ／ ファイル {{file}} バイト",
  "raw.size.exact": "✓ 一致",
  "raw.size.short": "— 画素が {{missing}} バイト足りません。寸法・型・読み飛ばしを見直してください。",
  "raw.size.trailing": "— 読まずに {{extra}} バイト残ります。寸法・型・読み飛ばしが合っているか確かめてください。",
  "raw.size.invalid": "幅・高さ・枚数・時相は 1 以上の整数、読み飛ばしは 0 以上の整数にしてください。",
  "raw.spacing.invalid": "画素間隔は正の数にしてください。",
  "raw.warn.geometry": "⚠ 向きと位置は入力した値です。元データの情報ではありません（取り込んだ画像にもその旨を記録します）。",
  "raw.result": "Raw {{files}} 件を変換し、{{instances}} 枚を取り込みました。",
  "raw.preview": "中央のスライスを見る",
  "raw.preview.caption": "{{name}} の {{slice}} 枚目（濃淡: {{min}}〜{{max}}）。模様が崩れていたら型・バイト順・幅を見直してください。",
};
export default dict;
