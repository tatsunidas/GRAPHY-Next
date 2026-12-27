/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "openRange." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "openRange.menu": "Open a range…",
  "openRange.title": "Open a range",
  "openRange.summary": "{{count}} images",
  "openRange.position": "position {{from}} to {{to}} mm",
  "openRange.byIndex": "Number",
  "openRange.byMm": "Position (mm)",
  "openRange.noIpp": "This series has no position data, so only numbers can be used.",
  "openRange.willOpen": "Will open {{count}} images",
  "openRange.open": "Open",
  "openRange.layoutFailed": "Could not get the series layout.",
  "openRange.fail.empty": "Enter a range.",
  "openRange.fail.unreadable": "Some input cannot be read.",
  "openRange.fail.outOfRange": "Outside this series.",
  "openRange.fail.notContiguous": "Only one contiguous range is allowed.",
  "openRange.fail.noIpp": "No position data, so position cannot be used.",
  "openRange.fail.noMatch": "No image falls in that interval.",
};
export default dict;
