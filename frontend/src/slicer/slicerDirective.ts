/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** プラグインが Slicer に指定する断面。起動情報（localStorage）に載せて渡す。 */
import type { ReconMode, Vec3 } from "../viewer/reslice";
import type { SlicerGeometry } from "../viewer/slicer";

export interface SlicerDirective {
  pluginName: string;
  /** 断面の中心と向き（患者 LPS mm）。3 つの向きは直交する単位ベクトル。 */
  geometry: SlicerGeometry;
  fovMm: [number, number];
  slab: { numSlices: number; thicknessMm: number; gapMm: number; mode: ReconMode } | null;
  /** 同じ指定を続けて出しても窓が受け取れるようにする。 */
  ts: number;
}

export function directiveGeometry(origin: Vec3, normal: Vec3, rowDir: Vec3): SlicerGeometry {
  const colDir: Vec3 = [
    normal[1] * rowDir[2] - normal[2] * rowDir[1],
    normal[2] * rowDir[0] - normal[0] * rowDir[2],
    normal[0] * rowDir[1] - normal[1] * rowDir[0],
  ];
  return { center: [...origin], rowDir: [...rowDir], colDir, normal: [...normal] };
}

/** 起動情報の文字列から指定を取り出す。同じシリーズを開いている窓が、読み直さずに断面を切り替えるために使う。 */
export function directiveFromCtx(raw: string | null, seriesUid: string): SlicerDirective | null {
  if (!raw) return null;
  try {
    const ctx = JSON.parse(raw) as { series?: { seriesInstanceUid?: string }; directive?: SlicerDirective };
    return ctx.series?.seriesInstanceUid === seriesUid && ctx.directive?.geometry ? ctx.directive : null;
  } catch {
    return null;
  }
}
