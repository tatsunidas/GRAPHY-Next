/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "cine2." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "cine2.start": "Cinematic mode: On (β)",
  "cine2.stop": "Cinematic mode: Off",
  "cine2.hint": "Cinematic mode: progressive Monte-Carlo volume path tracing for photorealistic rendering. Uses the current LUT / W-L; volume only (no mesh overlay). GPU-heavy.",
  "cine2.progress": "Cinematic mode: {{n}} / {{max}} frames",
  "cine2.unsupported": "Cinematic mode needs WebGL2 float buffers (unavailable on this GPU).",
  "cine2.error": "Cinematic mode could not read the volume.",
  "cine2.probing": "Cinematic mode: measuring the display…",
  "cine2.scale": "internal resolution 1/{{k}} (sharpens when you stop)",
  "cine2.confirm.title": "Running with software rendering",
  "cine2.confirm.body": "The GPU is not in use on this PC (software rendering). Cinematic mode takes about {{sec}} s per frame, so it converges slowly and looks coarse while you move the camera. Start anyway?",
  "cine2.confirm.unknown": "unknown",
  "cine2.confirm.start": "Start",
  "cine2.confirm.cancel": "Cancel",
  "cine2.resolution.full": "Resolution {{dims}} (original) · GPU {{mb}} MB",
  "cine2.resolution.reduced": "Reduced {{src}} → {{dims}} ({{from}} → {{to}} mm) · {{why}}",
  "cine2.reason.budget": "fitted to the GPU memory budget ({{source}})",
  "cine2.reason.max3d": "fitted to the 3D texture size limit",
  "cine2.source.user": "setting",
  "cine2.source.nvidia-free": "free memory of the NVIDIA GPU (nvidia-smi)",
  "cine2.source.shared": "estimate of the integrated GPU's shared memory",
  "cine2.source.record": "record of a previous failure",
  "cine2.source.unknown": "unknown",
  "cine2.lost.title": "Cinematic mode stopped (probably out of GPU memory)",
  "cine2.lost.body": "Needed {{need}} MB · GPU memory budget: {{budget}}",
  "cine2.lost.budgetUnknown": "unknown",
  "cine2.lost.retry": "Retry at a lower resolution",
  "cine2.lost.close": "Close",
};
export default dict;
