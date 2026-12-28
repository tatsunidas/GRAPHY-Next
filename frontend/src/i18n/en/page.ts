/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "page." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "page.prev": "Prev",
  "page.next": "Next",
  "page.indicator": "{{from}}–{{to}} of {{total}} (page {{page}}/{{pages}})",
};
export default dict;
