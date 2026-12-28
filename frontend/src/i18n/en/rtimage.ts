/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
const dict: Record<string, string> = {
  "rtimage.gantry": "Gantry {{v}}°",
  "rtimage.distances": "SID {{sid}} / SAD {{sad}}",
  "rtimage.isocenter": "Pixel {{v}} mm (at the isocenter plane)",
  "rtimage.noSpacing": "Pixel spacing, SID or SAD is missing, so lengths cannot be measured",
  "rtimage.absent": "not stated",
};
export default dict;
