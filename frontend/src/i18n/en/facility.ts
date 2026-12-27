/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "facility." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "facility.unavailable": "The facility resources settings could not be loaded.",
  "facility.intro": "Reads a facility-managed settings file (JSON) of resources (links and reference cards) and shows it in the Resources section of the main screen. The file is only read, never executed. Links must be https or mailto. Do not put patient information in it.",
  "facility.path": "Settings file (.json)",
  "facility.save": "Save",
  "facility.saved": "Saved.",
  "facility.serverSide": "On this server, the administrator sets the file location in the server configuration (environment variable GRAPHY_FACILITY_CONFIG_PATH). It cannot be changed here.",
  "facility.webNote": "In the web version the file location is set in the server configuration (for administrators). It cannot be changed here.",
  "facility.sec.status": "Load status",
  "facility.state.unconfigured": "Not configured. Enter the settings file location and a Resources section appears on the main screen.",
  "facility.state.ok": "Loaded: {{groups}} groups, {{items}} items ({{time}})",
  "facility.state.missing": "The settings file was not found. Check the location.",
  "facility.state.error": "Cannot read it: {{reason}}{{where}}. {{kept}}",
  "facility.where": " (at {{path}})",
  "facility.keptPrevious": "The last valid content is still shown.",
  "facility.nothingShown": "Nothing can be shown yet.",
  "facility.notices": "Loaded {{count}} notice(s). Each appears at the top of the main screen at its time.",
  "facility.noticeIssues": "{{count}} notice(s) are not shown for the following reasons.",
  "facility.err.time": "Invalid date and time (an offset is required, e.g. 2026-12-01T22:00:00+09:00)",
  "facility.err.time-order": "The end is not after the start",
  "facility.doc": "See \"Facility resources panel\" in the user documentation for the file format and an example.",
  "facility.err.parse": "not valid JSON",
  "facility.err.schema": "wrong structure",
  "facility.err.schema-version": "a newer format than this app understands",
  "facility.err.limit": "over a limit on count, depth or length",
  "facility.err.url": "a link is not https or mailto",
  "facility.err.id-duplicate": "duplicate id",
  "facility.err.not-a-file": "not a file (specify a .json file, not a folder)",
  "facility.err.extension-not-allowed": "the extension is not .json",
  "facility.err.file-too-large": "the file is too large (512 KiB max)",
  "facility.err.decode-failed": "not readable as UTF-8",
  "facility.err.read-failed": "the file cannot be read",
  "facility.err.path-unreadable": "the location is not valid",
  "facility.err.file-missing": "file not found",
  "facility.err.unknown": "unknown cause",
};
export default dict;
