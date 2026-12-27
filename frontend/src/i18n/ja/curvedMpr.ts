/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "curvedMpr." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "curvedMpr.title": "Curved MPR",
  "curvedMpr.loading": "Curved MPR を初期化中…",
  "curvedMpr.noContext": "Curved MPR の対象が未指定です。2D ビューアのタイルから開いてください。",
  "curvedMpr.noSeries": "シリーズが見つかりません。",
  "curvedMpr.needVolume": "Curved MPR には 3D ボリューム（複数スライス）が必要です。",
  "curvedMpr.error": "Curved MPR の構築に失敗しました",
  "curvedMpr.reference": "参照断面（曲線を描く）",
  "curvedMpr.preview": "Curved MPR（プレビュー）",
  "curvedMpr.hint": "ダブルクリックで点を追加 ・ 点をドラッグで移動 ・ 点を右クリックで削除",
  "curvedMpr.drawPrompt": "ダブルクリックしてカットポイントを指定してください。",
  "curvedMpr.pluginBanner": "プラグイン「{{name}}」が指定した中心線（{{n}} 点）",
  "curvedMpr.pluginEdited": "編集済み",
  "curvedMpr.pluginReset": "指定に戻す",
  "curvedMpr.outOfBounds": "中心線の {{n}} 点中 {{m}} 点がボリューム外です（最初: {{pos}} mm）。範囲外の区間は実データではありません。",
  "curvedMpr.pointCount": "制御点 {{n}}",
  "curvedMpr.dimUsed": "使用次元 C{{c}} / T{{tt}}",
  "curvedMpr.needPoints": "プレビューには中心線の点が 2 つ以上必要です。",
  "curvedMpr.previewInfo": "{{w}}×{{h}} px ・ {{px}} mm/px",
  "curvedMpr.secondAxis": "第2軸",
  "curvedMpr.frame.FIXED_Z": "固定Z（パノラマ）",
  "curvedMpr.frame.ROTATION_MINIMIZING": "捩れ最小（CPR）",
  "curvedMpr.projection": "投影",
  "curvedMpr.proj.CENTERLINE_ONLY": "中心線のみ",
  "curvedMpr.proj.AVERAGE": "平均",
  "curvedMpr.proj.MIP": "MIP",
  "curvedMpr.proj.MINIP": "MinIP",
  "curvedMpr.band": "帯半幅",
  "curvedMpr.axisMin": "第2軸 min",
  "curvedMpr.axisMax": "第2軸 max",
  "curvedMpr.resetCurve": "曲線をリセット",
  "curvedMpr.save": "DB に保存",
  "curvedMpr.saving": "保存中…",
  "curvedMpr.saved": "保存しました。新しいシリーズはメイン画面で利用できます。",
  "curvedMpr.saveFailed": "保存に失敗しました",
  "curvedMpr.saveNeedResult": "先に曲線を描いてください。",
};
export default dict;
