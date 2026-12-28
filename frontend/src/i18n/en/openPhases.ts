/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "openPhases." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "openPhases.register": "The series differ slightly in position, field of view or orientation (tilt up to 10°). In 3D they are resampled onto the first phase's grid and rigidly registered (this does not correct motion) before display. This can take tens of seconds per phase.",
  "openPhases.title": "Open as phases in 3D",
  "openPhases.open": "Open in 3D (phases)",
  "openPhases.menu": "Phases in 3D… ({{count}})",
};
export default dict;
