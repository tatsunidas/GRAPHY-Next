/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "nondicom." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  // NonDicomImporter
  "nondicom.title": "Non-DICOM Import (PDF / Image / Video / NIfTI / Raw)",
  "nondicom.standaloneOnly": "This feature is available only in the desktop (standalone) app.",
  "nondicom.target": "Import target",
  "nondicom.target.existing": "Add to selected study: {{name}} / {{desc}}",
  "nondicom.target.new": "Import as a new study",
  "nondicom.patient": "Patient / Study info",
  "nondicom.series": "Series",
  "nondicom.files": "Files",
  "nondicom.pickFiles": "Select files…",
  "nondicom.pathUnavailable": "Could not get file paths (please run the desktop app).",
  "nondicom.mixed": "Images, PDF and video are mixed. Please import each type separately.",
  "nondicom.supported": "Supported: PDF / images (png,jpg,bmp,gif,tif) / video (MP4 directly; AVI etc. need ffmpeg) / NIfTI (.nii, .nii.gz) / ANALYZE (.hdr+.img) / raw data (via 'Choose raw files').",
  "nondicom.video.needsFfmpeg": "This is a video. Playback in the 2D Viewer is coming later.",
  "nondicom.noFiles": "No files selected.",
  "nondicom.unsupported": "unsupported",
  "nondicom.video.soon": "video: planned",
  "nondicom.run": "Import",
  "nondicom.running": "Importing…",
  "nondicom.result": "Result",
  "nondicom.result.summary": "Imported {{imported}} / Skipped {{skipped}} / Failed {{failed}}",
};
export default dict;
