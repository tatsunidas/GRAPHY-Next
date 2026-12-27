/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * ボリューム表示（MPR・3D）の階調。シリーズの中央の画像の指定に従う。
 */
import { imageLoader, metaData } from "@cornerstonejs/core";

import type { LookupTable } from "./lutTable";
import { dicomTone } from "./toneCurve";
import { headerVoiFunction, voiLutOf } from "./voiLut";

export type SeriesTone = { readonly kind: "sigmoid" } | { readonly kind: "voilut"; readonly lut: LookupTable };

/** 線形なら null。 */
export async function seriesToneOf(imageIds: readonly string[]): Promise<SeriesTone | null> {
  const id = imageIds[Math.floor(imageIds.length / 2)];
  if (!id) return null;
  const module = metaData.get("voiLutModule", id) as { windowCenter?: unknown; windowWidth?: unknown } | undefined;
  const hasWindow = module?.windowCenter !== undefined && module?.windowWidth !== undefined;
  // 表は画像の中身にあるので、窓が無いときだけ読み込んで確かめる。
  if (!hasWindow) {
    try {
      await imageLoader.loadAndCacheImage(id);
    } catch {
      return null;
    }
  }
  const lut = voiLutOf(id);
  const tone = dicomTone({ fn: headerVoiFunction(id), hasLut: !!lut, hasWindow, locked: false });
  if (tone === "sigmoid") return { kind: "sigmoid" };
  return tone === "voilut" && lut ? { kind: "voilut", lut } : null;
}
