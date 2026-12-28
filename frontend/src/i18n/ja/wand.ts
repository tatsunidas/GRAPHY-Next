/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "wand." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "wand.title": "Wand（領域成長）",
  "wand.mode2d": "2D",
  "wand.mode3d": "3D",
  "wand.seed": "シード（制御点）",
  "wand.seedValue": "信号値",
  "wand.connectivity": "Connectivity（連結性）",
  "wand.threshold": "しきい値（許容差）",
  "wand.thresholdInput": "しきい値を手入力（Enter または フォーカスアウトで適用）",
  "wand.commit": "確定",
  "wand.cancel": "キャンセル",
  "wand.method": "方式",
  "wand.method.tolerance": "許容差",
  "wand.method.ge": "以上",
  "wand.method.le": "以下",
  "wand.method.range": "範囲",
  "wand.lower": "下限",
  "wand.upper": "上限",
  "wand.value": "しきい値",
  "wand.count": "塗ったボクセル",
  "wand.truncated": "上限（4,000,000 ボクセル）で打ち切りました。結果は途中までです。",
  "wand.seedRejected": "シードの値が条件を満たさないため、何も塗っていません。",
  "wand.valueKind.calibrated": "判定値: Rescale 適用値（{{unit}}）",
  "wand.valueKind.calibratedNoUnit": "判定値: Rescale 適用値",
  "wand.valueKind.stored": "判定値: 画素値（Rescale なし）",
  "wand.valueKind.luminance": "判定値: 輝度（カラー画像）",
};
export default dict;
