/**
 * ボリュームにする前に、画像ごとにばらつく画素の型をそろえる。
 *
 * <p>画像の読み込み部品は 1 枚ずつ最小・最大値に合わせて型を選ぶ（0 だけの画像は 8 bit）。一方 cornerstone は、
 * ボリュームの型を一部の画像だけで決める（描画は先頭・中央・末尾、全ボクセルの読み出しは先頭の 1 枚）。
 * そのままだと、型が足りないボリュームに大きい値が下位ビットだけ入る（1000 が 232 になる）。
 */
import { cache, utilities } from "@cornerstonejs/core";

export type PixelTypeName = "Uint8Array" | "Int16Array" | "Uint16Array" | "Float32Array";

export interface PixelTypeInfo {
  /** 画素の配列の型名。 */
  type: string;
  min: number;
  max: number;
}

const CONSTRUCTORS = { Uint8Array, Int16Array, Uint16Array, Float32Array } as const;

/**
 * 全部の画像の値がそのまま入り、ボリュームに使える型。型がそろっていて使える型なら null（何もしなくてよい）。
 */
export function commonPixelType(images: readonly PixelTypeInfo[]): PixelTypeName | null {
  if (!images.length) return null;
  const first = images[0].type;
  if (first in CONSTRUCTORS && images.every((i) => i.type === first)) return null;
  const min = Math.min(...images.map((i) => i.min));
  const max = Math.max(...images.map((i) => i.max));
  const fractional = images.some((i) => i.type === "Float32Array" || i.type === "Float64Array");
  if (fractional) return "Float32Array";
  if (min < 0) return min >= -32768 && max <= 32767 ? "Int16Array" : "Float32Array";
  if (max > 65535) return "Float32Array";
  return max > 255 ? "Uint16Array" : "Uint8Array";
}

/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * キャッシュ済みの画像の型が混ざっていたら、全部を共通の型へ入れ直す（値は変えない）。カラー画像があれば何もしない。
 * `sizeInBytes` はキャッシュが出し入れで同じ値を使うので触らない。
 */
export function unifyPixelTypes(imageIds: readonly string[]): PixelTypeName | null {
  const images: any[] = [];
  for (const id of imageIds) {
    const image = cache.getImage(id) as any;
    if (!image) continue;
    if (image.color) return null;
    images.push(image);
  }
  const target = commonPixelType(
    images.map((i) => ({ type: i.getPixelData().constructor.name, min: i.minPixelValue, max: i.maxPixelValue })),
  );
  if (!target) return null;
  const Wide = CONSTRUCTORS[target];
  for (const image of images) {
    const data = image.getPixelData();
    if (data.constructor.name === target) continue;
    const wide = new Wide(data);
    if (image.imageFrame) image.imageFrame.pixelData = wide;
    image.getPixelData = () => wide;
    image.voxelManager = utilities.VoxelManager.createImageVoxelManager({
      scalarData: wide,
      width: image.columns,
      height: image.rows,
      numberOfComponents: 1,
    });
    image.dataType = target;
  }
  return target;
}
