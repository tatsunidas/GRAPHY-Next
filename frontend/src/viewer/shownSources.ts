/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 表示中の画像の画素が、どの元の画像から来ているか。合成した表示（厚みスライス・差分・断面の切り替え）は
 * DICOM のタグを持たないので、焼き込みの有無や塗りつぶしの範囲は元の画像で判定する。
 */
import { imageLoader } from "@cornerstonejs/core";
import { dsaNativeImageId } from "./dsaLoader";
import { dataSetOf } from "./overlayText";
import { reformatSourceImageIds } from "./reformat";
import { thickSlabSliceImageIds } from "./thickSlab";

export interface ShownSources {
  /** file: 1 枚の画像（差分は表示中のフレーム）。slab: 厚みスライス。reformat: 断面の切り替え。 */
  kind: "file" | "slab" | "reformat";
  /** 元の画像の imageId。引けなければ空。 */
  ids: string[];
}

export function shownSourcesOf(imageId: string): ShownSources {
  const slab = thickSlabSliceImageIds(imageId);
  if (slab) return { kind: "slab", ids: slab };
  const cut = reformatSourceImageIds(imageId);
  if (cut) return { kind: "reformat", ids: cut };
  if (!imageId.startsWith("graphy-dsa:")) return { kind: "file", ids: [imageId] };
  const native = dsaNativeImageId(imageId);
  return { kind: "file", ids: native ? [native] : [] };
}

/** 元の画像のタグ。キャッシュに無ければ読み込む。読めなければ null。 */
async function loadedDataSet(imageId: string) {
  const cached = dataSetOf(imageId);
  if (cached) return cached;
  try {
    await imageLoader.loadAndCacheImage(imageId);
  } catch {
    return null;
  }
  return dataSetOf(imageId);
}

/** 一度に読む枚数。 */
const BATCH = 16;

/**
 * 表示中の画像に「焼き込みあり」（BurnedInAnnotation=YES）の記録があるか。元の画像の 1 枚でも YES なら true。
 * YES が無く、読めない元の画像があるときは "unknown"（「なし」にしない）。
 */
export async function burnedInOf(imageId: string): Promise<boolean | "unknown"> {
  const { ids } = shownSourcesOf(imageId);
  let unknown = ids.length === 0;
  for (let i = 0; i < ids.length; i += BATCH) {
    const sets = await Promise.all(ids.slice(i, i + BATCH).map(loadedDataSet));
    for (const ds of sets) {
      if (!ds) unknown = true;
      else if (String(ds.string?.("x00280301") ?? "").trim().toUpperCase() === "YES") return true;
    }
  }
  return unknown ? "unknown" : false;
}
