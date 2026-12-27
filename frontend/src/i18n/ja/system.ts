/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "system." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  // System メニュー: Log / MemoryMonitor
  "system.log": "ログ",
  "system.memoryMonitor": "メモリモニタ",
  "system.memoryMonitor.desktopOnly": "OS のメモリモニタはデスクトップ（standalone）アプリでのみ起動できます。",
  "system.memoryMonitor.failed": "OS のメモリモニタの起動に失敗しました。",
};
export default dict;
