/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "selftest." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  // Rendering self-test (fw/self-test-design.md)
  "selftest.run": "Run test",
  "selftest.running": "Running…",
  "selftest.gpu": "GPU",
  "selftest.unknown": "unknown",
  "selftest.preview": "Read-back image",
  "selftest.disclaimer": "This screen is a functional check. It does not demonstrate suitability for clinical use. A pass only means this synthetic data was drawn with this orientation and these proportions.",
  "selftest.status.pass": "Pass",
  "selftest.status.fail": "Fail",
  "selftest.status.pending": "Not run",
  "selftest.status.idle": "—",
  "selftest.row.render": "3D rendering",
  "selftest.row.orientation": "Left/right orientation",
  "selftest.row.spacing": "Pixel spacing handling",
  "selftest.row.distance": "Distance ratio",
  "selftest.row.hardware": "Hardware acceleration",
  "selftest.reason.needsWebgl2": "Requires WebGL2 (not run)",
  "selftest.reason.drawn": "Drawn",
  "selftest.reason.allBackground": "All pixels were background",
  "selftest.reason.needsRender": "Requires 3D rendering (not run)",
  "selftest.reason.noReadback": "Rendered output could not be read back (not run)",
  "selftest.reason.renderError": "Error while rendering",
  "selftest.reason.markerRight": "Marker appeared on the right of the screen",
  "selftest.reason.markerLeft": "Marker appeared on the left (left/right reversed)",
  "selftest.reason.markerMissing": "Marker not found",
  "selftest.reason.extraBlobs": "Unexpected shapes in the image (cannot identify the marker)",
  "selftest.reason.aspectMatch": "Aspect ratio matches",
  "selftest.reason.aspectMismatch": "Aspect ratio does not match",
  "selftest.reason.ratioMatch": "Distance ratio matches",
  "selftest.reason.ratioMismatch": "Distance ratio does not match",
  "selftest.reason.tooSmall": "Image too small for the precision (not run)",
  "selftest.title": "Rendering self-test",
  "selftest.intro": "Renders synthetic data in 3D and checks left-right orientation, pixel spacing and distance ratios. Runs only when you press the button; results are not saved (they are included in 'Copy' above).",
  "selftest.reason.hardwareYes": "Rendering on the GPU",
  "selftest.reason.softwareRender": "Software rendering (GPU not used)",
  "selftest.reason.kindUnknown": "Cannot determine (not run)",
};
export default dict;
