/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "tagext." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "tagext.title": "Tag Extractor",
  "tagext.scope.searchList": "Target: the whole current search list (per series, representative image)",
  "tagext.dict.search": "Search tag dictionary (keyword / 0010,0010 / 00100010)",
  "tagext.addNested": "Add nested…",
  "tagext.private.label": "Private:",
  "tagext.private.name": "Name (optional)",
  "tagext.private.creator": "Private Creator (optional)",
  "tagext.presets": "Presets",
  "tagext.selected": "Selected tags ({{n}})",
  "tagext.selected.empty": "No tags. Add from the dictionary, or use Add nested / Private input.",
  "tagext.saveList": "Save tag list (.properties)",
  "tagext.loadList": "Load tag list",
  "tagext.notRun": "Run \"Extract\" to see results here.",
  "tagext.run": "Extract",
  "tagext.running": "Extracting…",
  "tagext.saveCsv": "Save CSV",
  "tagext.result": "{{rows}} rows ({{studies}} studies)",
  "tagext.loaded": "Loaded {{count}} tags",
  "tagext.errors": "{{n}} error(s)",
  "tagext.err.dict": "Failed to load the tag dictionary.",
  "tagext.err.badTag": "Invalid tag number (8 hex digits required): {{tag}}",
  "tagext.err.noSearch": "Search in MainScreen first (the search list is the target).",
  "tagext.err.noStudies": "No studies in the search list.",
  "tagext.err.noTags": "Select at least one tag to extract.",
  "tagext.nested.title": "Edit sequence tag path",
  "tagext.nested.help": "Pick from the dictionary or enter a private tag, stack segments, and reorder. Intermediate = SQ, last = non-SQ.",
  "tagext.nested.path": "Path being built",
  "tagext.nested.empty": "(no segments yet)",
  "tagext.nested.add": "Add this path",
  "tagext.err.empty": "No segments.",
  "tagext.err.midNotSq": "Intermediate segment must be a sequence (SQ): {{tag}}",
  "tagext.err.endIsSq": "The last segment must be an extractable value, not SQ: {{tag}}",
};
export default dict;
