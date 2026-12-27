/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "cine." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  // シネ再生（XA/XRF のフレーム軸。fw/angio-design.md §5.6）
  "cine.play": "再生",
  "cine.pause": "一時停止",
  "cine.loop": "ループ",
  "cine.speed": "速度",
  "cine.prevFrame": "前フレーム",
  "cine.nextFrame": "次フレーム",
  "cine.fps": "{{fps}} fps",
  "cine.fpsSource.frameTimeVector": "フレームレートの根拠: FrameTimeVector (0018,1065)（可変間隔で再生）",
  "cine.fpsSource.frameTime": "フレームレートの根拠: FrameTime (0018,1063)",
  "cine.fpsSource.cineRate": "フレームレートの根拠: CineRate (0018,0040)",
  "cine.fpsSource.recommendedDisplayFrameRate": "フレームレートの根拠: RecommendedDisplayFrameRate (0008,2144)",
  "cine.fpsSource.default": "フレームレートのタグが無いため既定値（15 fps）で再生しています",
};
export default dict;
