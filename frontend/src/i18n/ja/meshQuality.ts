/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "meshQuality." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "meshQuality.title": "面の品質",
  "meshQuality.keep": "残す三角形",
  "meshQuality.smoothing": "平滑化",
  "meshQuality.smoothing.none": "なし",
  "meshQuality.smoothing.standard": "標準（15 回）",
  "meshQuality.smoothing.strong": "強い（30 回）",
  "meshQuality.before": "元",
  "meshQuality.after": "結果",
  "meshQuality.triangles": "三角形",
  "meshQuality.area": "表面積",
  "meshQuality.volume": "体積",
  "meshQuality.short": "指定の割合まで減らせませんでした（結果は {{percent}} %）。形を壊さない範囲で止まっています。",
  "meshQuality.note": "形が変わります。薄い壁や細い血管は消える・痩せることがあります。計測は元の面か ROI で行ってください。",
  "meshQuality.noValues": "画像の値の色分けは引き継がず、単色の面になります。",
  "meshQuality.compute": "計算",
  "meshQuality.computing": "計算中 {{pct}}%",
  "meshQuality.cancel": "中止",
  "meshQuality.add": "面を追加",
  "meshQuality.added": "面を追加しました。",
  "meshQuality.error.not-found": "元の面がありません。",
  "meshQuality.error.not-mesh": "この物体には使えません。",
  "meshQuality.error.busy": "別の計算が実行中です。",
  "meshQuality.error.empty-surface": "面が残りませんでした。割合を大きくしてください。",
  "meshQuality.error.failed": "計算に失敗しました。",
};
export default dict;
