/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "patientMatch." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "patientMatch.contains": "部分",
  "patientMatch.prefix": "前方",
  "patientMatch.exact": "完全",
  "patientMatch.title": "{{field}}の一致の方式（大文字・小文字は区別しません）",
  "patientMatch.hint.contains": "部分一致",
  "patientMatch.hint.prefix": "前方一致",
  "patientMatch.hint.exact": "完全一致（全体を入力）",
};
export default dict;
