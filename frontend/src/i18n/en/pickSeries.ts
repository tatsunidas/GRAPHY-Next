/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "pickSeries." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "pickSeries.title": "Select series",
  "pickSeries.filter.name": "Patient name",
  "pickSeries.filter.id": "Patient ID",
  "pickSeries.filter.from": "Study date from",
  "pickSeries.filter.to": "to",
  "pickSeries.filter.modality": "Modality",
  "pickSeries.limited": "Selectable: {{list}}",
  "pickSeries.loading": "Loading…",
  "pickSeries.error": "Cannot load studies: {{message}}",
  "pickSeries.seriesError": "Cannot load series",
  "pickSeries.empty": "No studies match",
  "pickSeries.unnamed": "(no name)",
  "pickSeries.images": "{{n}} images",
  "pickSeries.count": "{{n}} series selected",
  "pickSeries.clear": "Clear selection",
  "pickSeries.cancel": "Cancel",
  "pickSeries.ok": "OK ({{n}})",
};
export default dict;
