/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "page." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "page.prev": "前へ",
  "page.next": "次へ",
  "page.indicator": "{{from}}〜{{to}} / 全{{total}}件（{{page}}/{{pages}}ページ）",
};
export default dict;
