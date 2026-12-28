/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "dbTransfer." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "dbTransfer.button": "To another DB…",
  "dbTransfer.title": "Copy or move to another database folder",
  "dbTransfer.help": "The study is placed in the inbox of the selected database and imported when you switch to it. Reports, ROIs, registrations, plugin records, GLAM results and XA calibrations travel with it; if the destination already has different ones, they are kept rather than overwritten.",
  "dbTransfer.target": "Destination",
  "dbTransfer.noTargets": "No destination yet. Use \"Choose folder…\" to pick a database folder or an empty folder.",
  "dbTransfer.pick": "Choose folder…",
  "dbTransfer.pickTitle": "Choose the destination database folder",
  "dbTransfer.mode": "Method",
  "dbTransfer.copy": "Copy (keep it in this database)",
  "dbTransfer.move": "Move (remove from this database after the copy is verified)",
  "dbTransfer.runCopy": "Copy",
  "dbTransfer.runMove": "Move",
  "dbTransfer.running": "Transferring…",
  "dbTransfer.moveConfirm": "Move \"{{desc}}\" to {{target}} and remove it from this database?",
  "dbTransfer.doneCopy": "Copied {{files}} files ({{size}}). They will be imported when you switch to the destination database.",
  "dbTransfer.doneMove": "Moved {{files}} files ({{size}}). They will be imported when you switch to the destination database.",
  "dbTransfer.doneMovePartial": "The copy to the destination finished, but {{remaining}} image files could not be deleted and remain in the source database.",
  "dbTransfer.reason.targetMissing": "Choose a destination",
  "dbTransfer.reason.targetNotFound": "The destination folder was not found",
  "dbTransfer.reason.targetNotWritable": "The destination folder is not writable",
  "dbTransfer.reason.targetHasSemicolon": "Locations containing \";\" cannot be used",
  "dbTransfer.reason.targetIsCurrent": "Cannot transfer to the database in use",
  "dbTransfer.reason.targetNotDbFolder": "Choose a database folder or an empty folder",
  "dbTransfer.reason.notEnoughSpace": "Not enough free space at the destination",
  "dbTransfer.reason.studyNotFound": "Study not found (reload the list)",
  "dbTransfer.reason.localOnly": "This operation is available only on this computer",
  "dbTransfer.inbox.title": "Studies from another database were imported",
  "dbTransfer.inbox.result": "From {{from}}: imported {{imported}}, already present {{skipped}}, failed {{failed}}, related-data conflicts {{conflicts}}",
  "dbTransfer.inbox.kept": "Conflicting related data and files that could not be imported are kept in the inbox of the database folder (nothing was overwritten).",
  "dbTransfer.inbox.stale": "{{count}} interrupted transfer(s) were not imported. Run the transfer again from the source database.",
  "dbTransfer.plugin.missing": "Plug-in “{{id}}” is not installed on this computer. Its records were imported; install version {{from}} (the source version) to use them.",
  "dbTransfer.plugin.different": "Plug-in “{{id}}” versions differ (source {{from}}, this computer {{to}}). Its records were imported.",
  "dbTransfer.plugin.unknown": "Records of plug-in “{{id}}” were imported. The source version is unknown (this computer has {{to}}).",
  "dbTransfer.reason.cacheModeUnsupported": "This database keeps its master copy on Drive, so copy and move are unavailable. First run Settings → Data → Drive → Save everything locally",
};
export default dict;
