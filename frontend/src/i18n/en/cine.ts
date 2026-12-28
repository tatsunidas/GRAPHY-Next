/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "cine." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  // Cine playback (frame axis of XA/XRF. fw/angio-design.md §5.6)
  "cine.play": "Play",
  "cine.pause": "Pause",
  "cine.loop": "Loop",
  "cine.speed": "Speed",
  "cine.prevFrame": "Previous frame",
  "cine.nextFrame": "Next frame",
  "cine.fps": "{{fps}} fps",
  "cine.fpsSource.frameTimeVector": "Frame rate from FrameTimeVector (0018,1065) — played at variable intervals",
  "cine.fpsSource.frameTime": "Frame rate from FrameTime (0018,1063)",
  "cine.fpsSource.cineRate": "Frame rate from CineRate (0018,0040)",
  "cine.fpsSource.recommendedDisplayFrameRate": "Frame rate from RecommendedDisplayFrameRate (0008,2144)",
  "cine.fpsSource.default": "No frame-rate tag present; playing at the default 15 fps",
};
export default dict;
