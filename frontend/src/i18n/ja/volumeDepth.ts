/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "volumeDepth." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "volumeDepth.missing": "欠けたスライス（{{n}} 枚）を補間",
  "volumeDepth.missingHint": "スライスが欠けているシリーズです。欠けた位置を、前後のスライスから奥行き方向に線形補間して等間隔の体積にしています。補間した面は画像として存在しません。ROI は元のスライスにだけ載せ、計測値（体積など）は元のスライスから求めます。",
  "volumeDepth.irregular": "不規則な間隔を補間（元 {{from}} 枚 → {{to}} 枚、{{spacing}} mm）",
  "volumeDepth.irregularHint": "スライスの間隔が不規則なシリーズです。最小の間隔で等間隔の格子を取り直し、奥行き方向に線形補間しています。補間した面は画像として存在しません。ROI は元のスライスにだけ載せ、計測値（体積など）は元のスライスから求めます。",
  "volumeDepth.sbs": "間隔は SpacingBetweenSlices から",
  "volumeDepth.sbsHint": "スライスの位置（IPP）から間隔を求められなかったため、タグ SpacingBetweenSlices（スライス中心どうしの距離）の値を使っています。",
  "volumeDepth.thickness": "間隔はスライス厚からの推定",
  "volumeDepth.thicknessHint": "スライスの位置（IPP）も SpacingBetweenSlices も無いため、スライス厚の値を間隔とみなしています（隙間・重なりが無いという仮定の推定です）。体積などの mm・mL は推定値です。",
  "volumeDepth.unknown": "間隔が不明（mm を出しません）",
  "volumeDepth.unknownHint": "スライスの間隔を示す情報が無いため、1 mm として描いています。奥行きの mm・mL は出しません。",
  "volumeDepth.duplicates": "同じ位置に重なっているスライスがあるため、体積を作れません。時相や系列が混ざっていないか確認してください。",
};
export default dict;
