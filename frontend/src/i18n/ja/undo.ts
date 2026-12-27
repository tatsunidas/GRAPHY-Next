/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "undo." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "undo.undo": "元に戻す (Ctrl+Z)",
  "undo.redo": "やり直す (Ctrl+Shift+Z)",
};
export default dict;
