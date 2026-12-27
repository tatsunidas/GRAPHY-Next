/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "patientMatch." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "patientMatch.contains": "Contains",
  "patientMatch.prefix": "Starts with",
  "patientMatch.exact": "Exact",
  "patientMatch.title": "How to match {{field}} (case-insensitive)",
  "patientMatch.hint.contains": "partial match",
  "patientMatch.hint.prefix": "starts with",
  "patientMatch.hint.exact": "exact (enter the whole value)",
};
export default dict;
