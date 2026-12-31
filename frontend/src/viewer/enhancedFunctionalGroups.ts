/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 値の変換（Rescale）・窓・幾何が機能グループの中にだけある画像（Enhanced CT / MR / PET など）の
 * `modalityLutModule`・`voiLutModule`・`imagePlaneModule`。
 *
 * <p>読み込み部品は機能グループを 1 段しか重ねないので、入れ子の中の値は根から読めず、格納値のまま表示される。
 * ここで足すと、画素の変換（preScale）・初期の窓・2D・MPR・ROI・単位が同じ値を読む。
 *
 * <p>順は、根 → フレームごと → 共有。根に値がある画像と、どこにも無い画像には何も返さない（読み込み部品の
 * 既定のまま）。backend（npz・一覧情報）の {@code FunctionalGroupValues} も同じ順で読む。
 *
 * <p>幾何（位置・向き・画素間隔・スライス厚）は、frame 指定の無い 1 フレームの画像だけが対象。複数フレームは
 * 読み込み部品が {@code &frame=} の imageId で機能グループを重ねるが、frame 指定が無いと重ねないので根しか読まない。
 */
import { metaData } from "@cornerstonejs/core";

/* eslint-disable @typescript-eslint/no-explicit-any */

const PER_FRAME = "x52009230";
const SHARED = "x52009229";
const PIXEL_VALUE_TRANSFORMATION = "x00289145";
const FRAME_VOI_LUT = "x00289132";
const PLANE_POSITION = "x00209113";
const PLANE_ORIENTATION = "x00209116";
const PIXEL_MEASURES = "x00289110";

/** 幾何の属性と、それが入る機能グループ。 */
const GEOMETRY_GROUP: Record<string, string> = {
  x00200032: PLANE_POSITION, // ImagePositionPatient
  x00200037: PLANE_ORIENTATION, // ImageOrientationPatient
  x00280030: PIXEL_MEASURES, // PixelSpacing
  x00180050: PIXEL_MEASURES, // SliceThickness
  x00180088: PIXEL_MEASURES, // SpacingBetweenSlices
};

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

/** フレーム → 共有の順で、機能グループのシーケンス要素。 */
function groupElement(ds: any, frame: number, tag: string): any {
  const nested = (item: any) => {
    const e = item?.dataSet?.elements?.[tag];
    return e?.items?.[0]?.dataSet ? e : undefined;
  };
  return nested(ds?.elements?.[PER_FRAME]?.items?.[frame - 1]) ?? nested(ds?.elements?.[SHARED]?.items?.[0]);
}

/** フレーム → 共有の順で、機能グループの入れ子 1 件目。 */
function group(ds: any, frame: number, tag: string): any {
  return groupElement(ds, frame, tag)?.items[0].dataSet;
}

/** 幾何を機能グループから読む対象（frame 指定の無い 1 フレームの画像）。 */
function isSingleFrameImage(ds: any, imageId: string): boolean {
  if (/[?&]frame=\d+/.test(imageId)) return false;
  return !has(ds, "x00280008") || !(Number.parseInt(ds.string("x00280008"), 10) > 1);
}

/** 幾何の属性 {@code tag} を読むデータセット。根に値があればそのまま {@code ds}。 */
export function geometrySourceOf(ds: any, imageId: string, tag: string): any {
  if (!ds || has(ds, tag) || !isSingleFrameImage(ds, imageId)) return ds;
  const g = group(ds, 1, GEOMETRY_GROUP[tag]);
  return g && has(g, tag) ? g : ds;
}

/**
 * 根に無い位置・向き・画素間隔が機能グループにある画像について、そのシーケンスを根に重ねたデータセット。
 * 読み込み部品の {@code imagePlaneModule} は「根の属性 → 根にあるシーケンス」の順で読むので、これを渡せば
 * 返す形も順も部品のままになる。対象外は undefined。
 */
export function geometryDataSet(ds: any, imageId: string): any {
  if (!ds || !["x00200032", "x00200037", "x00280030"].some((t) => geometrySourceOf(ds, imageId, t) !== ds)) return undefined;
  const elements = { ...ds.elements };
  for (const tag of [PLANE_POSITION, PLANE_ORIENTATION, PIXEL_MEASURES]) {
    const e = groupElement(ds, 1, tag);
    if (e) elements[tag] = e;
  }
  return Object.assign(Object.create(ds), { elements });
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

let loadedDataSetOf: ((url: string) => unknown) | undefined;

/** 機能グループにある、そのフレームの先頭の窓。根に窓がある画像・読み込み前は null。 */
export function frameWindowOf(imageId: string): { center: number; width: number } | null {
  const ref = datasetRefOf(imageId);
  const ds = ref && loadedDataSetOf?.(ref.url);
  const voi = ref && ds ? functionalGroupVoiLut(ds, ref.frame) : undefined;
  return voi ? { center: voi.windowCenter[0], width: voi.windowWidth[0] } : null;
}

/**
 * @param dataSetOf 読み込み済みのデータセットを URL で引く（未読み込みは undefined）。
 * @param metadataOf 読み込み部品がデータセットからモジュールを組む関数（幾何に使う）。
 */
export function registerFunctionalGroupValuesProvider(
  dataSetOf: (url: string) => unknown,
  metadataOf?: (type: string, imageId: string, ds: any) => unknown,
): void {
  loadedDataSetOf = dataSetOf;
  metaData.addProvider((type: string, imageId: unknown) => {
    if (typeof imageId !== "string") return undefined;
    if (type !== "modalityLutModule" && type !== "voiLutModule" && type !== "imagePlaneModule") return undefined;
    const ref = datasetRefOf(imageId);
    if (!ref) return undefined;
    const ds = dataSetOf(ref.url);
    if (!ds) return undefined;
    if (type === "imagePlaneModule") {
      const merged = geometryDataSet(ds, imageId);
      return merged && metadataOf ? metadataOf(type, imageId, merged) : undefined;
    }
    return type === "modalityLutModule" ? functionalGroupModalityLut(ds, ref.frame) : functionalGroupVoiLut(ds, ref.frame);
  }, 100);
}
