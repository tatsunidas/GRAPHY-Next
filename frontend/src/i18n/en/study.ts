/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "study." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  // study browser
  "study.list.title": "Studies",
  "study.list.total": "Total: {{n}}",
  "study.prompt": "Set search conditions and run a search.",
  "study.empty": "No studies (they appear after receiving/importing).",
  "study.empty.filtered": "No studies match the search conditions.",
  "study.empty.conditions": "Conditions in use:",
  "study.empty.clearPeriod": "Remove the date condition",
  "study.empty.today": " (today)",
  "study.empty.fuzzy": " (fuzzy match)",
  "study.empty.hidden": "Hidden studies are excluded",
  "study.actions.hide": "Hide",
  "study.actions.hide.note": "Removes them from the list. Images are not deleted. Bring them back with \"Show hidden studies\".",
  "study.actions.hide.result": "Hidden studies: {{n}}",
  "study.actions.unhide": "Unhide",
  "study.actions.unhide.result": "Unhidden studies: {{n}}",
  "study.actions.delete": "Delete…",
  "study.actions.error": "The operation failed",
  "study.hidden.badge": "Hidden",
  "study.hidden.show": "Show hidden studies ({{n}} in total)",
  "study.report.final": "Finalized report ({{count}})",
  "study.report.draft": "Draft report ({{count}})",
};
export default dict;
