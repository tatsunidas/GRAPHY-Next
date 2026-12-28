/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "mobile." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  // Mobile UI (fw/mobile-ui-design.md). Single-screen shell, web mode only.
  "mobile.switchToMobile": "Switch to mobile UI",
  "mobile.toDesktop": "Desktop UI",
  "mobile.back": "Back",
  "mobile.title.studies": "Studies",
  "mobile.title.series": "Series",
  "mobile.title.viewer": "Viewer",
  "mobile.title.report": "Report",
  "mobile.resetAll": "Reset",
  "mobile.offline": "Offline",
  "mobile.offlineNoServer": "Not connected to the server. The study list will be shown when the connection is back.",
  "mobile.updateReady": "A new version is available. Tap to reload",
  "mobile.fuse": "Overlay",
  "mobile.report.attach": "Attach to report",
  "mobile.report.attachHint": "Use \"Attach to report\" in the viewer to add the image you are looking at.",
  "mobile.report.edit": "Edit",
  "mobile.report.preview": "Preview",
  "mobile.report.saved": "Saved.",
  "mobile.report.finalized": "Finalized (DICOM-SR generated).",
  "mobile.search.placeholder": "Patient ID or name",
  "mobile.range.today": "Today",
  "mobile.range.week": "1 week",
  "mobile.range.month": "1 month",
  "mobile.range.year": "1 year",
  "mobile.range.all": "All",
  "mobile.underConstruction": "This screen is still under construction; its contents are being filled in step by step. To work now, switch to the desktop UI from the top right.",
  "mobile.webOnly": "The mobile UI targets browsers (web mode). Please use the desktop UI in the desktop app.",
};
export default dict;
