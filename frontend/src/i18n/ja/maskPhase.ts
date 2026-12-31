/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "maskPhase." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "maskPhase.newScope": "新しい塗りの範囲",
  "maskPhase.shared": "全時相で共有",
  "maskPhase.each": "時相ごと",
  "maskPhase.eachNow": "時相ごと（今は T{{n}}/{{total}}）",
  "maskPhase.split": "時相ごとに分ける",
  "maskPhase.splitBody": "今の形を {{total}} つの時相すべてにコピーします。その後は時相ごとに直せます。",
  "maskPhase.splitDo": "分ける",
  "maskPhase.tooLarge": "メモリが足りないため、時相ごとに分けられませんでした。",
  "maskPhase.byPosition": " 時相の情報が無い面は、表示中の時相（T{{n}}）に載せました。",
};
export default dict;
