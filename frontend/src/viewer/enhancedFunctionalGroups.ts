/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 値の変換（Rescale）と窓が機能グループの中にだけある画像（Enhanced CT / MR / PET など）の
 * `modalityLutModule` と `voiLutModule`。
 *
 * <p>読み込み部品は機能グループを 1 段しか重ねないので、入れ子の中の値は根から読めず、格納値のまま表示される。
 * ここで足すと、画素の変換（preScale）・初期の窓・2D・MPR・ROI・単位が同じ値を読む。
 *
 * <p>順は、根 → フレームごと → 共有。根に値がある画像と、どこにも無い画像には何も返さない（読み込み部品の
 * 既定のまま）。backend（npz・一覧情報）の {@code FunctionalGroupValues} も同じ順で読む。
 */
import { metaData } from "@cornerstonejs/core";

/* eslint-disable @typescript-eslint/no-explicit-any */

const PER_FRAME = "x52009230";
const SHARED = "x52009229";
const PIXEL_VALUE_TRANSFORMATION = "x00289145";
const FRAME_VOI_LUT = "x00289132";

/** imageId → データセットの URL とフレーム番号（1 始まり。指定が無ければ 1）。wadouri 系でなければ null。 */
export function datasetRefOf(imageId: string): { url: string; frame: number } | null {
  const m = /^(wadouri|dicomweb|dicomfile):(.*)$/.exec(imageId);
  if (!m) return null;
  const f = /^(.*)[?&]frame=(\d+)$/.exec(m[2]);
  return f ? { url: f[1], frame: Number(f[2]) } : { url: m[2], frame: 1 };
}

function has(ds: any, tag: string): boolean {
  const e = ds?.elements?.[tag];
  return !!e && (e.length > 0 || !!e.items?.length);
}

/** フレーム → 共有の順で、機能グループの入れ子 1 件目。 */
function group(ds: any, frame: number, tag: string): any {
  const nested = (item: any) => item?.dataSet?.elements?.[tag]?.items?.[0]?.dataSet;
  return nested(ds?.elements?.[PER_FRAME]?.items?.[frame - 1]) ?? nested(ds?.elements?.[SHARED]?.items?.[0]);
}

export function functionalGroupModalityLut(ds: any, frame: number) {
  // 根の Rescale・Modality LUT の表がある画像は、そのまま
  if (has(ds, "x00281052") || has(ds, "x00281053") || has(ds, "x00283000")) return undefined;
  const g = group(ds, frame, PIXEL_VALUE_TRANSFORMATION);
  if (!g || (!has(g, "x00281052") && !has(g, "x00281053"))) return undefined;
  return {
    rescaleIntercept: g.floatString("x00281052") as number | undefined,
    rescaleSlope: g.floatString("x00281053") as number | undefined,
    rescaleType: g.string("x00281054") as string | undefined,
  };
}

function numbers(ds: any, tag: string): number[] | undefined {
  const values = String(ds.string(tag) ?? "")
    .split("\\")
    .map((s) => Number.parseFloat(s));
  return values.length && values.every(Number.isFinite) ? values : undefined;
}

export function functionalGroupVoiLut(ds: any, frame: number) {
  if (has(ds, "x00281050") || has(ds, "x00283010")) return undefined;
  const g = group(ds, frame, FRAME_VOI_LUT);
  if (!g) return undefined;
  const windowCenter = numbers(g, "x00281050");
  const windowWidth = numbers(g, "x00281051");
  if (!windowCenter || !windowWidth) return undefined;
  return { windowCenter, windowWidth, voiLUTFunction: g.string("x00281056") as string | undefined };
}

/** @param dataSetOf 読み込み済みのデータセットを URL で引く（未読み込みは undefined）。 */
export function registerFunctionalGroupValuesProvider(dataSetOf: (url: string) => unknown): void {
  metaData.addProvider((type: string, imageId: unknown) => {
    if ((type !== "modalityLutModule" && type !== "voiLutModule") || typeof imageId !== "string") return undefined;
    const ref = datasetRefOf(imageId);
    if (!ref) return undefined;
    const ds = dataSetOf(ref.url);
    if (!ds) return undefined;
    return type === "modalityLutModule" ? functionalGroupModalityLut(ds, ref.frame) : functionalGroupVoiLut(ds, ref.frame);
  }, 100);
}
