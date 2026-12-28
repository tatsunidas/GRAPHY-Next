/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "listCol." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "listCol.button": "Columns",
  "listCol.title": "List columns",
  "listCol.search": "Search the dictionary (keyword or tag)",
  "listCol.nested": "Specify sequence / private tag…",
  "listCol.add": "Add",
  "listCol.empty": "No columns added. Search the dictionary and add one.",
  "listCol.heading": "Heading",
  "listCol.where": "Shown in",
  "listCol.where.study": "Study list",
  "listCol.where.series": "Series list",
  "listCol.where.both": "Both",
  "listCol.up": "Move up",
  "listCol.down": "Move down",
  "listCol.remove": "Remove this column",
  "listCol.note": "Values are read from one representative image of each series of the studies on screen (nothing is written to DICOM files or the index). Added columns cannot be sorted or filtered.",
  "listCol.noSort": "Added columns cannot be sorted (values are read only for the page on screen)",
  "listCol.absent": "This tag is not present",
  "listCol.notLocal": "The file is not on this PC (it is only on Drive). It is not fetched just for the list, so the value was not read",
  "listCol.unreadable": "The file is missing or cannot be read",
  "listCol.notReturned": "Not available from the PACS (the PACS does not return this attribute)",
  "listCol.incomplete": "Some series could not be read (showing what could be read)",
};
export default dict;
