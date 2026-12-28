/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** {@link ./initialWindow} に渡す読み出し（モダリティ値と、余白の区間）。 */
import { paddingRangeOf, readModalitySlice } from "./pixelCalibration";
import type { SliceValues } from "./initialWindow";

export async function readModalityValues(imageId: string): Promise<SliceValues | null> {
  const slice = await readModalitySlice(imageId, { suv: false });
  return slice ? { values: slice.values, padding: paddingRangeOf(imageId, { suv: false }) } : null;
}

/** 値が校正値（SUV）の単位の版（描画の voiRange を校正値で決めていた経路用）。 */
export async function readModalityValuesCalibrated(imageId: string): Promise<SliceValues | null> {
  const slice = await readModalitySlice(imageId);
  return slice ? { values: slice.values, padding: paddingRangeOf(imageId) } : null;
}
