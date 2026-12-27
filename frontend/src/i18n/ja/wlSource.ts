/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "wlSource." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "wlSource.label": "窓の出自",
  "wlSource.header": "DICOM",
  "wlSource.computed": "自動",
  "wlSource.user": "手動",
  "wlSource.sync": "同期",
  "wlSource.plugin": "プラグイン",
  "wlSource.fallback.no-overlap": "自動（DICOM の窓は値の外）",
  "wlSource.fallback.collapsed": "自動（Rescale で値域が潰れる）",
  "wlSource.fallbackDetail": "DICOM の窓 {{center}}/{{width}} では濃淡が出ないため、値から求めた窓にしています（値の範囲 {{min}}〜{{max}}）。",
};
export default dict;
