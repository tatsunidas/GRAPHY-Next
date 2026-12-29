/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "operator." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "operator.name": "Display name",
  "operator.name.help": "Used in the accept/reject records of AI results.",
  "operator.affiliation": "Affiliation",
  "operator.role": "Role",
  "operator.role.help": "Same choices as the report editor roles. If unspecified, you are not added to new reports.",
  "operator.role.unspecified": "Unspecified",
  "operator.note": "There is no identity check (login). Records say \"self-declared (not authenticated)\".\nOn a shared PC, change this whenever the user changes.",
  "operator.bar.unset": "Operator: not set",
  "operator.bar.name": "Operator: {{name}}",
  "operator.bar.nameRole": "Operator: {{name}} ({{role}})",
  "operator.prompt.title": "Enter the operator name",
  "operator.prompt.lead": "A record needs the operator name. Nothing is recorded until it is saved.",
  "operator.prompt.affiliation": "Affiliation (optional)",
  "operator.prompt.role": "Role (optional)",
  "operator.prompt.save": "Save and record",
  "operator.prompt.cancel": "Cancel",
  "operator.prompt.saveError": "Could not save the name, so nothing was recorded. Check that the backend is running and try again ({{error}})",
};
export default dict;
