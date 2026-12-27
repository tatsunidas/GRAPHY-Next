/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "filterImg." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "filterImg.menu": "フィルタ画像（LoG）",
  "filterImg.title": "フィルタ画像（LoG）",
  "filterImg.field.target": "対象シリーズ",
  "filterImg.valuesHint": "例 2, 4, 6 ／ 走査 1:3:0.5（開始:終了:刻み）。0 はフィルタなしなので指定できません",
  "filterImg.listLine": "r {{r}} mm → σ {{s}} mm",
  "filterImg.dim.2d": "2D（面内）",
  "filterImg.dim.3d": "3D（体積）",
  "filterImg.calibration.noneWarn": "校正しない（Bq/mL のまま）: フィルタ画像の値は放射能濃度に対する値で、SUV とは比べられません。作ったシリーズの単位は Bq/mL で、記録に「校正なし」と残します。",
  "filterImg.calibration.help": "PET は SUV に校正してからフィルタを掛け、作るシリーズの単位は SUV（SUVbw など）です。体重・投与量・時刻などが DICOM に無いと、理由つきで失敗します（0 や既定値では埋めません）。",
  "filterImg.note": "画像全体に掛け、元と同じ位置・画素間隔のシリーズをスケールごとに保存します。値は表示用に 16 bit へ丸めるため、ROI の数値は「Radiomics 特徴量（ROI）」の表を使ってください。LoG は等方の格子が前提で、3D は 3 軸、2D は面内の 2 軸が揃っている必要があります。",
  "filterImg.run": "作成",
  "filterImg.running": "作成中…",
  "filterImg.cancelJob": "取り消し",
  "filterImg.progress": "スケール {{done}} / {{total}}（r {{r}} mm）・{{seconds}} 秒",
  "filterImg.saved": "フィルタ画像を {{n}} 本保存しました（1 本目を開きます）",
  "filterImg.err.failed": "フィルタ画像を作れませんでした。",
  "filterImg.err.zero": "0 はフィルタなしです。0 より大きい値を指定してください。",
  "filterImg.err.truncate": "切り捨て（σ の倍数）は 1〜10 で指定してください。",
};
export default dict;
