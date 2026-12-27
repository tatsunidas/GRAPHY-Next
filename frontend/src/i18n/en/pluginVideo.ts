/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "pluginVideo." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "pluginVideo.derived.title": "A plugin will save a derived series to the archive",
  "pluginVideo.derived.series": "Series description",
  "pluginVideo.derived.frames": "Frames taken from the source video",
  "pluginVideo.derived.ok": "Save",
  "pluginVideo.derived.note": "Saved as a DERIVED series in the same patient and study as the source video, with the [Plugin] prefix, the plugin name and version, and references to the source video and frames.",
  "pluginVideo.batch.title": "A plugin will write to the archive in a batch",
  "pluginVideo.batch.importVideos": "Videos to import",
  "pluginVideo.batch.importDicom": "DICOM files to import",
  "pluginVideo.batch.derived": "Derived series (summaries) to save",
  "pluginVideo.batch.ok": "Start the batch",
  "pluginVideo.batch.note": "You are asked only once. During the batch the plugin imports and saves only within the scope above. Written series carry the [Plugin] prefix and the plugin name and version.",
  "pluginVideo.consent.title": "A plugin will import videos into the archive",
  "pluginVideo.consent.plugin": "Plugin",
  "pluginVideo.consent.patient": "Patient",
  "pluginVideo.consent.patientExisting": "Existing patient {{id}} ({{name}})",
  "pluginVideo.consent.patientNew": "New patient {{id}} ({{name}})",
  "pluginVideo.consent.modality": "Format",
  "pluginVideo.consent.modalityUS": "Import as US Multi-frame (ultrasound video)",
  "pluginVideo.consent.modalityVideo": "Import as Video Photographic",
  "pluginVideo.consent.files": "{{n}} video(s)",
  "pluginVideo.consent.frameValues": "SR written alongside",
  "pluginVideo.consent.ok": "Import",
  "pluginVideo.consent.provenance": "Imported series are marked with the [Plugin] prefix and the plugin name and version. The same video is never imported twice.",
  "pluginVideo.consent.patientPerFile": "Set per video (see the table below)",
  "pluginVideo.consent.colFile": "File",
  "pluginVideo.consent.colSeries": "Series description",
};
export default dict;
