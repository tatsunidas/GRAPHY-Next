/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "window." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "window.fullscreen": "フルスクリーン（枠なし最大化）",
  "window.maximize": "最大化",
  "window.minimize": "最小化",
  "window.restore": "元に戻す（最大化・フルスクリーンを解除）",
};
export default dict;
