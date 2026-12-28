/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * VOI LUT Sequence (0028,3010) の読み取り。表の形は Modality LUT と同じで、{@code lutTable.ts} で読む。
 * 項目が複数あるときは先頭を使う。
 */
import { cache, metaData } from "@cornerstonejs/core";

import { parseLut, type LookupTable } from "./lutTable";
import { voiFunctionOf, type VoiFunction } from "./voiFunction";

const BIG_ENDIAN_TRANSFER_SYNTAX = "1.2.840.10008.1.2.2";

/* eslint-disable @typescript-eslint/no-explicit-any */
/** dicom-parser のデータセットから表を読む。表が無い・読めないときは null。 */
export function voiLutFromDataSet(ds: any): LookupTable | null {
  const item = ds?.elements?.x00283010?.items?.[0]?.dataSet;
  if (!item) return null;
  const desc = item.elements?.x00283002;
  const element = item.elements?.x00283006;
  if (!desc || !element || !(element.length > 0)) return null;
  let data = item.byteArray.subarray(element.dataOffset, element.dataOffset + element.length) as Uint8Array;
  if (ds.string("x00020010") === BIG_ENDIAN_TRANSFER_SYNTAX) {
    const swapped = new Uint8Array(data.length);
    for (let i = 0; i + 1 < data.length; i += 2) {
      swapped[i] = data[i + 1];
      swapped[i + 1] = data[i];
    }
    data = swapped;
  }
  // 表の先頭に写す値の型は VR に従う。VR が無い（implicit）ときは、入力（Modality LUT・Rescale の後）が負になりうるかで決める。
  const signed =
    desc.vr === "SS" ? true
    : desc.vr === "US" ? false
    : signedVoiInput(ds);
  const parsed = parseLut([0, 1, 2].map((i) => item.uint16("x00283002", i)), data, signed);
  return parsed.ok ? parsed.lut : null;
}

/** 表の入力（Modality LUT・Rescale の後の画像の値）が負になりうるか。表の VR が無いときの先頭値の符号に使う。 */
export function signedVoiInput(ds: any): boolean {
  return ds?.uint16?.("x00280103") === 1 || Number(ds?.string?.("x00281052") ?? 0) < 0;
}

/** 読み込み済みの画像について {@link signedVoiInput}。読み込んでいなければ false。 */
export function voiInputSigned(imageId: string): boolean {
  return signedVoiInput((cache.getImage(imageId) as any)?.data);
}

const byDataSet = new WeakMap<object, LookupTable | null>();

/** 読み込み済みの画像の VOI LUT。表が無い・読み込んでいないときは null。 */
export function voiLutOf(imageId: string): LookupTable | null {
  const ds = (cache.getImage(imageId) as any)?.data;
  if (!ds || typeof ds !== "object") return null;
  let lut = byDataSet.get(ds);
  if (lut === undefined) {
    lut = voiLutFromDataSet(ds);
    byDataSet.set(ds, lut);
  }
  return lut;
}

/** 画像の VOI LUT Function。 */
export function headerVoiFunction(imageId: string): VoiFunction {
  return voiFunctionOf((metaData.get("voiLutModule", imageId) as { voiLUTFunction?: unknown } | undefined)?.voiLUTFunction);
}
