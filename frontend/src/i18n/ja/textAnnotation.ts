/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "textAnnotation." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "textAnnotation.title": "注釈の文字",
  "textAnnotation.hint": "Enter で確定・Esc で取り消し。空のまま確定すると注釈は作られません。",
  "textAnnotation.hint.arrow": "Enter で確定・Esc で取り消し。空のまま確定すると、文字なしの矢だけが残ります。",
  "textAnnotation.ok": "OK",
  "textAnnotation.cancel": "キャンセル",
};
export default dict;
