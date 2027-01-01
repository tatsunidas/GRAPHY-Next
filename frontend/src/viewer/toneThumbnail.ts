/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 一覧やレポートの小さい画像のうち、SIGMOID・VOI LUT の指定を持つものを描く。印刷のキー画像と同じ描き方。
 * それ以外の画像（線形・カラー・PT）は描かずに false を返し、呼び出し側が従来の描き方をする。
 * `float` を指定すると、画素が小数の画像も描く（描画ライブラリの CPU 経路は整数の表を引くので、小数の画素が抜ける）。
 */
import { imageLoader, metaData } from "@cornerstonejs/core";

import { grayscaleRgba } from "../print/printKeyImages";
import { getModalityCalibration } from "./pixelCalibration";
import { headerVoiFunction, voiLutOf } from "./voiLut";

export async function drawToneImage(canvas: HTMLCanvasElement, imageId: string, opts: { float?: boolean } = {}): Promise<boolean> {
  const image = await imageLoader.loadAndCacheImage(imageId);
  const series = metaData.get("generalSeriesModule", imageId) as { modality?: string } | undefined;
  if (image.color || series?.modality === "PT") return false;
  const voi = metaData.get("voiLutModule", imageId) as { windowCenter?: unknown; windowWidth?: unknown } | undefined;
  const float = !!opts.float && image.getPixelData() instanceof Float32Array;
  // 小数の画像の窓は、印刷と同じく読み込んだ画像のもの（ヘッダに無ければローダーが入れた画素値の範囲）。
  const windowOf = float ? image : voi;
  const center = Number([windowOf?.windowCenter].flat()[0]);
  const width = Number([windowOf?.windowWidth].flat()[0]);
  const hasWindow = Number.isFinite(center) && width > 0;
  const lut = hasWindow ? null : voiLutOf(imageId);
  const sigmoid = !lut && hasWindow && headerVoiFunction(imageId) === "SIGMOID";
  if (!lut && !sigmoid && !float) return false;

  const { scale, offset } = getModalityCalibration(image, imageId, { suv: false });
  const rgba = grayscaleRgba(image.getPixelData(), image.columns * image.rows, { scale, offset, center, width, sigmoid, lut, invert: image.invert });
  const native = document.createElement("canvas");
  native.width = image.columns;
  native.height = image.rows;
  native.getContext("2d")!.putImageData(new ImageData(rgba, image.columns, image.rows), 0, 0);
  // 大きさの決め方は、従来の描き方（高さを保ち、幅を画像の縦横比にする）と同じ。
  canvas.width = (canvas.height * image.columns) / image.rows;
  canvas.style.width = `${canvas.width / devicePixelRatio}px`;
  canvas.style.height = `${canvas.height / devicePixelRatio}px`;
  canvas.getContext("2d")!.drawImage(native, 0, 0, canvas.width, canvas.height);
  return true;
}
