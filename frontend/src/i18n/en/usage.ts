/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "usage." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "usage.enable": "Record how often features are used on this computer",
  "usage.note": "Daily counts per feature are kept on this computer only. Nothing is sent anywhere. Patients and users are not identified.",
  "usage.scope": "Only some features are counted (plugin launches, 2D tools, main screen functions). Actions by the assistant or external clients are not counted.",
  "usage.last30": "Last 30 days",
  "usage.empty": "Nothing recorded.",
  "usage.export": "Export as CSV…",
  "usage.exported": "Exported.",
  "usage.clear": "Delete records",
  "usage.clearConfirm": "All records will be deleted. This cannot be undone.",
  "usage.clearOk": "Delete",
  "usage.clearCancel": "Cancel",
  "usage.refresh": "Refresh",
  "usage.failed": "The operation failed.",
  "usage.file": "Record file: {{path}}",
  "usage.prefsError": "The setting could not be read, so recording is off.",
  "usage.statsError": "The record file cannot be read, so nothing more is recorded. \"Delete records\" starts again.",
  "usage.desktopOnly": "Usage records are available in the desktop app.",
  "usage.mainWindowOnly": "Open this setting from the main window.",
};
export default dict;
