/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "sr." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "sr.loading": "Loading the structured report…",
  "sr.error": "Cannot show the structured report: {{reason}}",
  "sr.empty": "No content.",
  "sr.untitled": "Structured report",
  "sr.items": "{{n}} items",
  "sr.truncated": "⚠ The content is cut off: {{reason}}",
  "sr.saveHtml": "Save as HTML",
  "sr.completion.COMPLETE": "Complete",
  "sr.completion.PARTIAL": "Partial",
  "sr.verification.VERIFIED": "Verified",
  "sr.verification.UNVERIFIED": "Unverified",
  "sr.verifiedBy": "Verified by",
  "sr.group.measurement": "Measurement",
  "sr.group.value": "Value",
  "sr.group.unit": "Unit",
  "sr.multi": "SR {{index}} / {{total}}",
};
export default dict;
