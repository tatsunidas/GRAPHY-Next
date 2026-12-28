/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "app." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  // app
  "app.subtitle": "Minimal startup check",
  "app.backendError": "Cannot connect to backend: {{error}}",
  "app.connecting": "Connecting…",
  "app.status.mode": "Mode",
  "app.status.app": "App",
  "app.status.version": "Version",
  "app.status.profiles": "Active profiles",
  "app.status.java": "Java",
  "app.mode.desktop": "Desktop (Electron / standalone)",
  "app.mode.web": "Web (browser)",
  "app.btn.db": "DB",
  "app.btn.dbTitle": "Database tables",
  "app.btn.settingsTitle": "Settings",
};
export default dict;
