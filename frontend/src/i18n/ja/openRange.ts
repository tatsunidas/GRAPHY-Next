/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "openRange." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "openRange.menu": "範囲を指定して開く…",
  "openRange.title": "範囲を指定して開く",
  "openRange.summary": "{{count}} 枚",
  "openRange.position": "位置 {{from}} 〜 {{to}} mm",
  "openRange.byIndex": "番号",
  "openRange.byMm": "位置 (mm)",
  "openRange.noIpp": "このシリーズには位置情報が無いため、番号だけで指定できます。",
  "openRange.willOpen": "{{count}} 枚を開きます",
  "openRange.open": "開く",
  "openRange.layoutFailed": "シリーズの構成を取得できませんでした。",
  "openRange.fail.empty": "範囲を入力してください。",
  "openRange.fail.unreadable": "読めない入力があります。",
  "openRange.fail.outOfRange": "このシリーズの範囲外です。",
  "openRange.fail.notContiguous": "連続した 1 つの範囲だけ指定できます（飛び飛びは不可）。",
  "openRange.fail.noIpp": "位置情報が無いため、位置では指定できません。",
  "openRange.fail.noMatch": "その区間に入る画像がありません。",
};
export default dict;
