/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "fusion." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "fusion.blend.name.difference": "difference",
  "fusion.blend.name.multiply": "multiply",
  "fusion.blend": "Blend",
  "fusion.blend.normal": "Normal",
  "fusion.blend.difference": "Difference (display)",
  "fusion.blend.multiply": "Multiply (display)",
  "fusion.blend.help": "Display-only blending of the rendered images (after W/L and LUT). It does not subtract pixel values (HU, SUV, etc.).",
  "fusion.blend.info": "Display-only blending. Pixel values stay those of the original background image.",
  "fusion.blend.info.detail": "The difference/product of the rendered images (after W/L and LUT) is shown. The background and foreground pixel values (HU, SUV, etc.) are not modified, and the status-bar values are unchanged. Opacity sets how strongly the blend applies (0% shows the background only). Foreground pixels below the window are transparent, so even Multiply keeps the background visible there. Use [Save as image...] to keep the result of calculating the pixel values.",
  "fusion.blend.saveImage": "Save as image...",
  "fusion.blend.saveImage.title": "Resample the foreground onto the background grid (with registration) and save the pixel-value calculation as a new series.",
  "fusion.blend.saveImage.unavailable": "Pixel-value calculation is unavailable for series without position information (IOP/IPP).",
};
export default dict;
