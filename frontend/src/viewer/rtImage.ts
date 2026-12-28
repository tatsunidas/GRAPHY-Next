/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * DICOM RT Image。画素の間隔は受像面（SID の位置）の値なので、アイソセンタ面（SAD の位置）の長さに換算する。
 * 患者座標を持たない画像なので、向きの記号や他の画像との重ね合わせは扱わない。
 */
export const RT_IMAGE_SOP_CLASS = "1.2.840.10008.5.1.4.1.1.481.1";

export interface RtImageInfo {
  /** アイソセンタ面での [行間隔, 列間隔] mm。画素間隔・SID・SAD のどれかが無ければ null。 */
  isocenterSpacing: [number, number] | null;
  sidMm: number | null;
  sadMm: number | null;
  gantryDeg: number | null;
}

interface DataSetLike {
  floatString(tag: string, index?: number): number | undefined;
}

export function rtImageInfoOf(ds: DataSetLike): RtImageInfo {
  const num = (tag: string, i = 0) => {
    const v = ds.floatString(tag, i);
    return typeof v === "number" && Number.isFinite(v) ? v : null;
  };
  const positive = (v: number | null) => (v !== null && v > 0 ? v : null);
  const row = positive(num("x30020011", 0));
  const col = positive(num("x30020011", 1));
  const sadMm = positive(num("x30020022"));
  const sidMm = positive(num("x30020026"));
  return {
    isocenterSpacing: row && col && sadMm && sidMm ? [(row * sadMm) / sidMm, (col * sadMm) / sidMm] : null,
    sidMm,
    sadMm,
    gantryDeg: num("x300a011e"),
  };
}
