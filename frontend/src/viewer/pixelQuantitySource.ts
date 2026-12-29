/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 画像（imageId）から、画素の値が何の量かを読む。決め方は {@link ./pixelQuantity}。 */
import { metaData } from "@cornerstonejs/core";
import { decideUnit, type PixelQuantity } from "./pixelQuantity";

export function quantityOfImage(imageId: string): PixelQuantity {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const lut: any = metaData.get("modalityLutModule", imageId) ?? {};
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const series: any = metaData.get("generalSeriesModule", imageId) ?? {};
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const pet: any = metaData.get("petSeriesModule", imageId) ?? {};
  return decideUnit({
    modality: series.modality,
    rescaleType: typeof lut.rescaleType === "string" ? lut.rescaleType : undefined,
    // Units(0054,1001)。web モードはここで読めないことがあり、そのときは backend が元の画像から決める。
    units: pet.units,
  });
}
