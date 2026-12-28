/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "filterLayer." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "filterLayer.menu": "Overlay filter layers",
  "filterLayer.title": "Overlay filter layers (colour-coded)",
  "filterLayer.note": "Overlay up to {{n}} derived \"LoG r …\" series of this study on the selected tile, each in its own colour. Only series whose grid (position, orientation, pixel spacing, matrix, slice count) matches the tile can be overlaid. Layers are display only and are not saved. The derived series are rounded to 16 bit for display; use the \"Radiomics features (ROI)\" table for ROI numbers.",
  "filterLayer.loading": "Checking the candidates…",
  "filterLayer.none": "This study has no \"LoG r …\" series to overlay. Make them first with Analysis ▸ Filter image (LoG)….",
  "filterLayer.legend": "LoG r {{r}} mm (σ {{s}} mm)",
  "filterLayer.already": "already overlaid",
  "filterLayer.maxReached": "At most {{n}} layers.",
  "filterLayer.apply": "Overlay",
  "filterLayer.notLog": "Cannot be read as a LoG filter image",
  "filterLayer.mismatch.missing": "The source or the layer has no position information, so the grids cannot be compared",
  "filterLayer.mismatch.size": "The matrix size differs from the source ({{detail}})",
  "filterLayer.mismatch.spacing": "The pixel spacing differs from the source ({{detail}})",
  "filterLayer.mismatch.orientation": "The image orientation differs from the source",
  "filterLayer.mismatch.count": "The slice count differs from the source ({{detail}})",
  "filterLayer.mismatch.position": "A slice position is shifted from the source ({{detail}})",
  "filterLayer.threshold": "Threshold",
  "filterLayer.side.negative": "Negative side (bright structures)",
  "filterLayer.side.positive": "Positive side",
  "filterLayer.sideHelp": "The LoG response is negative on bright structures (the IBSI definition). Choose the side to show. Pixels at or below the threshold are transparent, so the image underneath shows through unchanged.",
  "filterLayer.visible": "Show this layer (hide it without removing)",
  "filterLayer.remove": "Remove this layer",
};
export default dict;
