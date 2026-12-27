/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "vcut." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "vcut.roiNotExported": "ROI による切り取り {{n}} 件はファイルに含まれません。",
  "vcut.title": "切り取り（ボリューム）",
  "vcut.start": "✂ 投げ縄で切る",
  "vcut.reset": "すべて戻す",
  "vcut.barTitle": "ボリュームを切り取る",
  "vcut.hint": "左ドラッグで囲んで離すと、見ている向きに奥まで切ります。回すときは［終了］。",
  "vcut.progress": "処理中 {{pct}}%",
  "vcut.removed": "{{n}} ボクセルを切り取りました",
  "vcut.count": "切り取り {{n}} 回・{{ml}} mL",
  "vcut.modeOnly": "投げ縄は VR・MIP・MinIP で使えます。",
  "vcut.note": "表示だけの切り取りです（元の画像は変わりません）。スラブの平均は切った分だけ下がります。不透明度の設定によっては、切った所に色が付きます。",
  "vcut.export": "書き出し",
  "vcut.import": "読み込み",
  "vcut.badFile": "読み込めませんでした。3D の切り取り方のファイルではないか、壊れています。",
  "vcut.alignAsk": "別のボリュームで作った切り方です。位置の合わせ方を選んでください（拡大縮小・回転は合わせません）。",
  "vcut.alignCenter": "立体の中心を合わせる",
  "vcut.alignPatient": "患者座標のまま",
  "vcut.apply": "適用",
  "vcut.cancel": "やめる",
  "vcut.boneNotExported": "骨の除去 {{n}} 件はファイルに含まれません。",
};
export default dict;
