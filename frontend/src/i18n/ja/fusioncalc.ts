/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "fusioncalc." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "fusioncalc.title": "Fusion の演算結果を新規シリーズとして保存",
  "fusioncalc.note": "画面の差分・乗算は見た目の合成です。ここでは画素値（HU・SUV など）どうしを直接演算した画像を新規シリーズとして作ります。元の背景・前景のシリーズは変わりません。患者・検査・座標系は背景から引き継ぎます。",
  "fusioncalc.bg": "背景",
  "fusioncalc.fg": "前景",
  "fusioncalc.reg": "位置合わせ",
  "fusioncalc.reg.none": "なし（座標どうしをそのまま対応）",
  "fusioncalc.reg.auto": "自動位置合わせの結果を使用",
  "fusioncalc.reg.manual": "手動調整を使用",
  "fusioncalc.reg.both": "自動位置合わせ＋手動調整を使用",
  "fusioncalc.op.diff": "差分（前景 − 背景、符号付き）",
  "fusioncalc.op.absdiff": "差分（|前景 − 背景|、絶対値）",
  "fusioncalc.op.mult": "乗算（前景 × 背景）",
  "fusioncalc.desc": "シリーズ名",
  "fusioncalc.output": "出力: {{cols}}×{{rows}}×{{n}}（背景と同じ格子、約 {{mb}} MB）",
  "fusioncalc.store.derived": "保存形式: 背景のモダリティ（{{modality}}）・単位（{{unit}}）のまま。16bit ＋ Rescale を値域から設定します。",
  "fusioncalc.store.pm": "保存形式: Parametric Map（Modality=OT、32bit 浮動小数）。単位: {{unit}}。元のモダリティの量としては読めない値のためです。",
  "fusioncalc.confirmMemory": "背景・前景・結果で約 {{mb}} MB を使い、上限（{{limit}} MB）を超えます。続けますか？",
  "fusioncalc.noOverlap": "前景と背景が重なる範囲がありません。位置合わせを確認してください。",
  "fusioncalc.saved": "新しいシリーズを保存しました（{{n}} 枚、前景と重なった範囲 {{pct}}%）",
};
export default dict;
