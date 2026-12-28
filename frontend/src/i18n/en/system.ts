/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "system." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  // System menu: Log / MemoryMonitor
  "system.log": "Log",
  "system.memoryMonitor": "Memory Monitor",
  "system.memoryMonitor.desktopOnly": "The OS memory monitor can only be launched in the desktop (standalone) app.",
  "system.memoryMonitor.failed": "Failed to launch the OS memory monitor.",
};
export default dict;
