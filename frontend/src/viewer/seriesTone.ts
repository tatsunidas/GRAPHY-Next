/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * ボリューム表示（MPR・3D）の階調。シリーズの中央の画像の指定に従う。
 */
import { imageLoader, metaData } from "@cornerstonejs/core";

import type { LookupTable } from "./lutTable";
import { dicomTone, voiLutDomain } from "./toneCurve";
import { headerVoiFunction, voiLutOf } from "./voiLut";

export type SeriesTone = { readonly kind: "sigmoid" } | { readonly kind: "voilut"; readonly lut: LookupTable };

/** 線形なら null。 */
export async function seriesToneOf(imageIds: readonly string[]): Promise<SeriesTone | null> {
  const id = imageIds[Math.floor(imageIds.length / 2)];
  if (!id) return null;
  // 窓と表の有無はファイルの中身なので、読み込んでから調べる（読み込み済みならすぐ返る）。
  try {
    await imageLoader.loadAndCacheImage(id);
  } catch {
    return null;
  }
  const lut = voiLutOf(id);
  const tone = dicomTone({ fn: headerVoiFunction(id), hasLut: !!lut, hasWindow: !!dicomWindowOfImage(id), locked: false });
  if (tone === "sigmoid") return { kind: "sigmoid" };
  return tone === "voilut" && lut ? { kind: "voilut", lut } : null;
}

function dicomWindowOfImage(imageId: string): { center: number; width: number } | null {
  const m = metaData.get("voiLutModule", imageId) as { windowCenter?: unknown; windowWidth?: unknown } | undefined;
  const center = Number([m?.windowCenter].flat()[0]);
  const width = Number([m?.windowWidth].flat()[0]);
  return Number.isFinite(center) && width > 0 ? { center, width } : null;
}

export interface PanelTone {
  readonly tone: SeriesTone;
  /** この階調で最初に出す窓。VOI LUT は表の入力の区間、SIGMOID は DICOM の窓（無ければ null）。 */
  readonly window: { readonly center: number; readonly width: number } | null;
}

/** 自前で断面を描く画面（Slicer・Curved MPR・仮想内視鏡の断面）の階調と窓。線形なら null。 */
export async function panelToneOf(imageIds: readonly string[]): Promise<PanelTone | null> {
  const tone = await seriesToneOf(imageIds);
  if (!tone) return null;
  if (tone.kind === "voilut") {
    const d = voiLutDomain(tone.lut);
    return { tone, window: { center: (d.lower + d.upper) / 2, width: d.upper - d.lower } };
  }
  return { tone, window: dicomWindowOfImage(imageIds[Math.floor(imageIds.length / 2)]) };
}

/** 窓を利用者が変えた後の階調。VOI LUT は線形になる。 */
export function toneAfterWindowChange(tone: SeriesTone | null): SeriesTone | null {
  return tone?.kind === "voilut" ? null : tone;
}
