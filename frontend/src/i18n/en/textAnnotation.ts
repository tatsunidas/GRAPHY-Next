/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "textAnnotation." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "textAnnotation.title": "Annotation text",
  "textAnnotation.hint": "Enter to confirm, Esc to cancel. Confirming with empty text creates no annotation.",
  "textAnnotation.hint.arrow": "Enter to confirm, Esc to cancel. Confirming with empty text keeps the arrow without a label.",
  "textAnnotation.ok": "OK",
  "textAnnotation.cancel": "Cancel",
};
export default dict;
