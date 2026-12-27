/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "cut." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "cut.title": "3D カット",
  "cut.mode.inside": "内側を切る",
  "cut.mode.inside.hint": "投げ縄の内側（視線方向）に投影される部分をすべて除去。",
  "cut.mode.outside": "内側を残す",
  "cut.mode.outside.hint": "投げ縄の内側だけを残し、外側を除去。",
  "cut.done": "終了",
  "cut.hint": "ドラッグで投げ縄を描画。回転するにはカットを終了してください。",
  "cut.busy": "カット中…",
  "cut.removed": "{{n}} ボクセルを除去",
  "cut.none": "切り取り対象なし（投げ縄内にボクセルなし）",
  "cut.failed": "カットに失敗しました",
};
export default dict;
