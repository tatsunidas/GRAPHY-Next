/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "cutseg." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "cutseg.save": "DICOM SEG で保存…",
  "cutseg.title": "保存済みの切り取り（SEG）",
  "cutseg.none": "このスタディに SEG はありません。",
  "cutseg.refresh": "更新",
  "cutseg.apply": "適用",
  "cutseg.cancel": "中止",
  "cutseg.progress": "SEG を作っています {{pct}}%",
  "cutseg.noCuts": "切り取りが 0 回のため保存できません。",
  "cutseg.saved": "保存しました（切り取った領域 {{fg}} ボクセル・{{n}} スライス）。同じスタディに新しいシリーズ「3D Cut」ができました。",
  "cutseg.fail.empty": "切り取った領域がありません（空の SEG は作りません）。",
  "cutseg.fail.noReference": "元のシリーズの位置情報を読めないため保存できません。",
  "cutseg.fail.mismatch": "元のシリーズの格子と合わないため保存できません（別の場所に保存しないための停止です）: {{d}}",
  "cutseg.fail.noSpacing": "元のシリーズに画素の大きさ（画素間隔）の記録が無いため保存できません。",
  "cutseg.fail.failed": "保存に失敗しました。",
  "cutseg.fail.cancelled": "中止しました（何も保存していません）。",
  "cutseg.applyFail.multi": "セグメントを 1 つに決められない SEG は適用できません。",
  "cutseg.applyFail.grid": "面内の大きさがこのボリュームと違うため適用できません。",
  "cutseg.applyFail.placement": "このボリュームに当てられないため適用しません。",
  "cutseg.applyFail.outside": "このボリュームに無いスライスのフレームが {{d}} 枚あるため適用しません（一部だけ切れた状態を作らないため）。",
  "cutseg.applyFail.empty": "SEG に前景がありません。",
  "cutseg.applyFail.failed": "適用に失敗しました。",
  "cutseg.unsupported": "連結・再サンプルしたボリュームでは SEG の保存・適用は使えません。",
  "cutseg.note": "表示用の切り取りの記録です（診断用ではありません）。元の画像・元のシリーズは変わりません。",
  "cutseg.confirm.title": "外部の AI から、切り取りの保存が要求されました",
  "cutseg.confirm.body": "切り取り {{n}} 回・{{ml}} mL を、同じスタディの新しいシリーズ（DICOM SEG「3D Cut」）として保存します。元の画像は変わりません。",
  "cutseg.confirm.save": "保存",
  "cutseg.confirm.decline": "キャンセル",
};
export default dict;
