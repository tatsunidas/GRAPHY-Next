/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "vi." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "vi.menu": "値の点検…",
  "vi.title": "値の点検",
  "vi.tab.time": "時間曲線",
  "vi.refresh": "再取得",
  "vi.probePick": "Probe の点",
  "vi.noProbe": "Probe（点）を置いてから開いてください。置いたあとに点を動かしたときは「再取得」を押してください。",
  "vi.unsupportedAxis": "このシリーズ（フレームをスタックとして送る形式）は、時間曲線の対象外です。",
  "vi.loading": "読み込み中…",
  "vi.noValues": "この点で値を読めた時相がありません（画像が無い・断面が違う・画像の外）。",
  "vi.col.value": "値",
  "vi.col.offPlane": "面外距離 [mm]",
  "vi.col.image": "画像",
  "vi.copyCsv": "CSV をコピー",
  "vi.note": "補正なしの画素値（校正済み。SUV 校正中は SUV）です。フレーム長・減衰の補正は掛けていません。時相に同じ断面が無いときは値を出しません。",
  "vi.noSpacing": "スライス間隔が分からないため、面外距離で時相を除外していません（面外距離の列で確認してください）。",
};
export default dict;
