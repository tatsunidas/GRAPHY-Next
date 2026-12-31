/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */

/**
 * 読み込み部品と画面の間の口。判定は `colorPixelRules.ts`。
 *
 * <p>読み込み部品（`vite.cornerstoneColorFix.ts` で差し替え）が、画素を取り出す前にここへ聞く。直せないものは
 * 画像の読み込みを失敗させ、理由を imageId ごとに控える。部品の中で例外を投げると、読み込みの Promise が
 * 決着せず読み込み中のままになるので、拒否の Promise にして返す。
 */
import { useSyncExternalStore } from "react";
import { colorPixelProblem, type ColorPixelHeader, type ColorProblem } from "./colorPixelRules";
import type { ImageInfo } from "./imageInfo";

export { isEightBitTable as graphyIsEightBitTable, paletteEntryBytes as graphyPaletteEntryBytes } from "./colorPixelRules";

export interface ImageColorProblem {
  problem: ColorProblem;
  /** 画像が読めなくても画像情報に出せる項目。 */
  info: ImageInfo;
}

/** dicom-parser の DataSet のうち、ここで使う部分。 */
export interface HeaderDataSet {
  elements: Record<string, { length: number; encapsulatedPixelData?: boolean } | undefined>;
  string(tag: string): string | undefined;
  uint16(tag: string, index?: number): number | undefined;
  intString(tag: string): number | undefined;
}

const PALETTE_DESCRIPTORS = ["x00281101", "x00281102", "x00281103"];
const PALETTE_DATA = ["x00281201", "x00281202", "x00281203"];

export function colorProblemOfDataSet(ds: HeaderDataSet): ImageColorProblem | null {
  const photometric = ds.string("x00280004")?.trim();
  const pixel = ds.elements.x7fe00010;
  if (!photometric || !pixel) return null;
  const header: ColorPixelHeader = {
    photometric,
    rows: ds.uint16("x00280010") ?? 0,
    columns: ds.uint16("x00280011") ?? 0,
    samplesPerPixel: ds.uint16("x00280002") ?? 1,
    bitsAllocated: ds.uint16("x00280100") ?? 8,
    frames: ds.intString("x00280008") ?? 1,
    pixelBytes: pixel.encapsulatedPixelData ? undefined : pixel.length,
  };
  if (photometric === "PALETTE COLOR") {
    header.palette = {
      entries: PALETTE_DESCRIPTORS.map((t) => (ds.elements[t]?.length === 6 ? ds.uint16(t, 0) || 65536 : undefined)),
      bytes: PALETTE_DATA.map((t) => ds.elements[t]?.length),
      segmented: !!ds.elements.x00281221,
    };
  }
  const problem = colorPixelProblem(header);
  if (!problem) return null;
  return {
    problem,
    info: {
      modality: ds.string("x00080060"),
      rows: header.rows,
      columns: header.columns,
      bitsAllocated: header.bitsAllocated,
      bitsStored: ds.uint16("x00280101"),
      pixelRepresentation: ds.uint16("x00280103"),
      photometricInterpretation: photometric,
    },
  };
}

const problems = new Map<string, ImageColorProblem>();
const listeners = new Set<() => void>();

/** 読み込み部品の `getPixelData` から。直せないものは画素の代わりに理由を返す。 */
export function graphyColorGate(ds: HeaderDataSet): { graphyColorProblem: ImageColorProblem } | null {
  const found = colorProblemOfDataSet(ds);
  return found ? { graphyColorProblem: found } : null;
}

/** 読み込み部品の `createImage` から。理由を控えて、読み込みの失敗にする値を返す。 */
export function graphyReportColorProblem(imageId: string, found: ImageColorProblem): Error {
  problems.set(imageId, found);
  listeners.forEach((f) => f());
  return new Error(`unsupported color pixel data: ${found.problem.code}`);
}

const subscribe = (f: () => void) => {
  listeners.add(f);
  return () => void listeners.delete(f);
};

/** その画像が色の理由で読めなければ、理由。 */
export function useColorProblem(imageId: string | undefined): ImageColorProblem | null {
  return useSyncExternalStore(subscribe, () => (imageId ? problems.get(imageId) ?? null : null));
}
