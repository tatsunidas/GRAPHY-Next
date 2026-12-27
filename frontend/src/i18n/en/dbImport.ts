/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "dbImport." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "dbImport.button": "Import package…",
  "dbImport.title": "Import a transfer package into the current database",
  "dbImport.help": "Imports a package copied to an external drive or another folder (the folder written with “To another DB…”) into the current database. Existing data is never overwritten and the source is not modified. You choose the folder and review its contents in the next dialogs.",
  "dbImport.choose": "Choose source folder…",
  "dbImport.running": "Importing. Large studies take a while.",
  "dbImport.done": "Import finished ({{studies}} study(ies) from the package are in this database)",
  "dbImport.stopped": "The import stopped partway. Import again to add only what is missing.",
  "dbImport.package": "Package {{n}}",
  "dbImport.counts": "Images: imported {{imported}}, already present {{skipped}}, failed {{failed}} / related data: added {{added}}, identical {{same}}, conflicts {{conflicts}}",
  "dbImport.kept": "Conflicting related data and files that could not be imported were not overwritten and remain in the database folder’s inbox. Copy failed packages again from the source.",
  "dbImport.outcome.imported": "Imported",
  "dbImport.outcome.too-new": "This package was made by a newer version. Update GRAPHY-Next. Nothing was imported.",
  "dbImport.outcome.invalid-manifest": "The package manifest is unreadable or malformed. Nothing was imported.",
  "dbImport.outcome.incomplete": "Files are missing. Nothing was imported.",
  "dbImport.outcome.damaged": "Files do not match the manifest (damaged or altered). Nothing was imported.",
  "dbImport.outcome.failed": "Could not be imported.",
  "dbImport.reason.busy": "Another import is running. Try again after it finishes.",
  "dbImport.reason.no-packages": "No package in that folder. Choose the folder written with “To another DB…”.",
  "dbImport.reason.only-interrupted": "Only interrupted packages were found. Copy again from the source.",
  "dbImport.reason.too-new": "This package was made by a newer version. Update GRAPHY-Next.",
  "dbImport.reason.invalid-manifest": "The package manifest is unreadable or malformed.",
  "dbImport.reason.not-enough-space": "Not enough free space (about twice the package size is needed while importing).",
  "dbImport.reason.source-is-current": "The current database folder (or its parent or child) cannot be the source.",
  "dbImport.reason.other": "Could not start the import ({{code}}).",
};
export default dict;
