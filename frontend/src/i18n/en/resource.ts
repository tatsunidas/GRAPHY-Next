/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "resource." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "resource.title": "Resources",
  "resource.updated": "Updated {{date}}",
  "resource.open": "Open",
  "resource.contact": "Contact administrator",
  "resource.contact.subject": "About the resources panel",
  "resource.status.kept": "The resources settings file has a problem, so the last valid content is shown.",
  "resource.status.none": "The resources cannot be loaded. Please contact the administrator.",
};
export default dict;
