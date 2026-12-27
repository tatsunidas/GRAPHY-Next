/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "pluginNet." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "pluginNet.import.title": "A plugin will import downloaded data into the archive",
  "pluginNet.import.plugin": "Plugin",
  "pluginNet.import.label": "Data (as named by the plugin)",
  "pluginNet.import.file": "Downloaded file",
  "pluginNet.import.note": "DICOM files downloaded as open data are added to the archive the same way as a normal import. Their contents (patient and study fields) are kept as they are. Check the terms of use (license) shown by the source.",
  "pluginNet.import.ok": "Import",
  "pluginNet.import.notImportable": "Only a finished download of DICOM or ZIP can be imported",
};
export default dict;
