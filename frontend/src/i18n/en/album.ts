/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "album." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "album.col.select": "Select",
  "album.err": "Album operation failed: {{error}}",
  "album.bar.label": "Album",
  "album.bar.choose": "(choose an album)",
  "album.bar.manage": "Manage…",
  "album.bar.showing": "Showing album \"{{name}}\" ({{count}})",
  "album.bar.back": "Back to search",
  "album.add.selected": "{{n}} selected",
  "album.add.placeholder": "Add to album…",
  "album.add.new": "+ New album…",
  "album.add.result": "Added to \"{{name}}\" ({{added}} added, {{already}} already in it)",
  "album.new.name": "Name of the new album",
  "album.new.create": "Create and add",
  "album.remove.selected": "Remove from this album",
  "album.remove.note": "The studies themselves (images and index) are not deleted",
  "album.remove.result": "Removed {{n}} from the album (the studies themselves are not deleted)",
  "album.missing.title": "Not found ({{n}}): the study may have been deleted",
  "album.missing.row": "Not found",
  "album.missing.remove": "Remove",
  "album.missing.clear": "Remove all (clean up)",
  "album.manage.title": "Manage albums",
  "album.manage.empty": "No albums yet",
  "album.manage.count": "{{n}}",
  "album.manage.rename": "Rename",
  "album.manage.delete": "Delete",
  "album.manage.deleteConfirm": "Delete \"{{name}}\". Only the album is removed; the studies (images and index) are kept.",
  "album.manage.deleteYes": "Delete",
  "album.manage.newPlaceholder": "Name of the new album",
  "album.manage.create": "Create",
  "album.bar.batch": "Batch ROI features…",
  "album.bar.batchNeedsAlbum": "Choose an album first",
};
export default dict;
