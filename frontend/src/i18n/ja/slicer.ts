/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "slicer." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "slicer.loading": "Slicer を初期化中…",
  "slicer.base": "ベース断面",
  "slicer.recon": "斜め断面（プレビュー）",
  "slicer.noContext": "Slicer 対象が指定されていません。メインスクリーンでスタディ/シリーズを選択してください。",
  "slicer.noSeries": "シリーズが見つかりません。",
  "slicer.needVolume": "Slicer には 3D ボリューム（複数スライス）が必要です。",
  "slicer.error": "Slicer の構築に失敗しました",
  "slicer.lineHint": "カットラインをドラッグ＝位置移動、端の丸をドラッグ＝角度変更。",
  "slicer.previewApprox": "プレビューは AVERAGE 近似（確定生成は厳密）",
  "slicer.fovW": "FOV 幅",
  "slicer.fovH": "FOV 高",
  "slicer.thickness": "スライス厚",
  "slicer.gap": "Gap",
  "slicer.numSlices": "枚数",
  "slicer.reconMode": "再構成",
  "slicer.generate": "再構成",
  "slicer.save": "保存",
  "slicer.saveTodo": "DICOM 保存は次フェーズ（P3）で対応します。",
  "slicer.generated": "生成: {{n}} 枚 / {{rows}}×{{cols}}",
  "slicer.refPlane": "基準面",
  "slicer.reconstructing": "再構成中",
  "slicer.handleHint": "中央ハンドル=平行移動／四隅ハンドル=回転",
  "slicer.rotation": "回転(XYZ)",
  "slicer.centerVox": "中心(IJK)",
  "slicer.reverse": "スライス順を逆転",
  "slicer.saving": "保存中…",
  "slicer.saved": "保存しました（{{n}} スライス）。メインスクリーンで新シリーズを確認できます。",
  "slicer.saveFailed": "保存に失敗しました",
  "slicer.saveNeedGen": "先に「再構成」を実行してください。",
};
export default dict;
