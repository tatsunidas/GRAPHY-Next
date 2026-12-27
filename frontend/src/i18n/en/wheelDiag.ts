/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "wheelDiag." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "wheelDiag.title": "Wheel diagnostics (for tuning; changes no settings)",
  "wheelDiag.intro": "Measures what your mouse wheel actually reports. Roll the wheel over the box below to see deltaY, deltaMode, the interval for each event, and the slices counted by the same rule the viewers use. With a hyper-scroll (no-detent) mouse and a notched mouse, roll one full turn or 10 notches each, then use \"Copy report\" to pass the result on. Nothing is stored or sent.",
  "wheelDiag.pad": "Roll the wheel here",
  "wheelDiag.clear": "Clear",
  "wheelDiag.copy": "Copy report",
  "wheelDiag.copied": "Copied",
  "wheelDiag.copyFailed": "Could not copy. Select the text below and copy it.",
  "wheelDiag.summary": "{{count}} events / {{slices}} slices counted by the viewer rule",
  "wheelDiag.col.gap": "Gap [ms]",
  "wheelDiag.col.step": "Slices sent",
};
export default dict;
