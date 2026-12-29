/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { calibratedSpacingOf, isAspectOnly, aspectOf } from "./pixelAspect";
import { metaData, imageLoader, utilities as csUtils, type Types } from "@cornerstonejs/core";
import dicomImageLoader from "@cornerstonejs/dicom-image-loader";
import { suvForImageId } from "./suvStore";
import { getModalityCalibration } from "./pixelCalibration";
import { modalityLutOf, type ModalityLutState } from "./modalityLut";
import { calibrationForImageId } from "./xaCalibrationProvider";
import { geometrySourceOf } from "./enhancedFunctionalGroups";
import type { XaCalibration } from "./xaCalibration";

/**
 * 表示中スライスのキャリブレーション情報（輝度=Modality LUT / ボクセル / FOV）。
 * 値は Cornerstone の metaData プロバイダ（standalone は wadouri が dicom-parser で解析）から取得。
 */
export interface ImageInfo {
  modality?: string;
  rows?: number;
  columns?: number;
  /** 行間隔(縦/Y, mm) = PixelSpacing[0] */
  rowPixelSpacing?: number;
  /** 縦横比だけの画像（PixelAspectRatio。mm の寸法は無い）の比（垂直 ÷ 水平）。表示・world の縦横にだけ使う。 */
  pixelAspect?: number;
  /** 列間隔(横/X, mm) = PixelSpacing[1] */
  columnPixelSpacing?: number;
  sliceThickness?: number;
  /** スライス方向のボクセル奥行(mm)。算出は computeSliceSpacing 参照。 */
  sliceSpacing?: number;
  /** sliceSpacing の導出元。 */
  sliceSpacingSource?: SliceSpacingSource;
  /** FOV = columns × columnPixelSpacing（横, mm） */
  fovWidthMm?: number;
  /** FOV = rows × rowPixelSpacing（縦, mm） */
  fovHeightMm?: number;
  rescaleSlope?: number;
  rescaleIntercept?: number;
  /** RescaleType(0028,1054): 校正済み画素値の単位（CT は "HU" 等）。 */
  rescaleType?: string;
  /** Modality LUT Sequence を持つ画像の扱い（当てた・当てない理由）。持たない画像は undefined。 */
  modalityLut?: ModalityLutState;
  windowCenter?: number;
  windowWidth?: number;
  bitsAllocated?: number;
  bitsStored?: number;
  /** 0=符号なし, 1=符号あり(2の補数) */
  pixelRepresentation?: number;
  photometricInterpretation?: string;
  /** ImageOrientationPatient(IOP) が存在するか（向きマーカー表示の可否） */
  hasOrientation?: boolean;
  /** ImagePositionPatient(0020,0032): スライス左上画素のワールド座標 [x,y,z](mm, LPS)。 */
  imagePositionPatient?: [number, number, number];
  /** SUV 校正済み（PET）の乗数。SUV = modalityValue × suvScale。未校正は undefined。 */
  suvScale?: number;
  /** SUV 単位ラベル（"SUVbw" 等）。 */
  suvUnit?: string;
  /** SUVR の参照領域（適用時に測った値）。 */
  suvRef?: { label: string; mean: number; unit: string; n: number };
  /**
   * XA/XRF の空間校正の解決結果（`fw/angio-design.md` §7）。XA 以外は undefined。
   * **出自を必ず画面に出す**ための情報で、mm/px 自体は既に imagePlaneModule へ注入済み。
   */
  xaCalibration?: XaCalibration;
}

function firstNumber(v: unknown): number | undefined {
  if (Array.isArray(v)) return typeof v[0] === "number" ? v[0] : undefined;
  return typeof v === "number" ? v : undefined;
}

/** imageId から表示・キャリブレーション情報を集約する。 */
/**
 * 校正済み画素値の表示単位。
 *
 * <p>RescaleType(0028,1054) があればそれ（"US"＝未指定は除外）、無ければ CT のみ "HU"、
 * それ以外は単位なし。画面のカーソル値表示と、プラグイン host API の `getViewState().unit` で共用する。
 */
export function calibratedUnit(info?: ImageInfo | null): string {
  const rt = info?.rescaleType?.trim();
  if (rt && rt.toUpperCase() !== "US") return rt;
  return info?.modality === "CT" ? "HU" : "";
}

export function readImageInfo(imageId: string): ImageInfo {
  /* eslint-disable @typescript-eslint/no-explicit-any */
  const series: any = metaData.get("generalSeriesModule", imageId) ?? {};
  const plane: any = metaData.get("imagePlaneModule", imageId) ?? {};
  const pixel: any = metaData.get("imagePixelModule", imageId) ?? {};
  const voi: any = metaData.get("voiLutModule", imageId) ?? {};
  const modalityLut: any = metaData.get("modalityLutModule", imageId) ?? {};
  /* eslint-enable @typescript-eslint/no-explicit-any */

  const rows: number | undefined = plane.rows ?? pixel.rows;
  const columns: number | undefined = plane.columns ?? pixel.columns;
  // mm の寸法は校正済みのときだけ。縦横比だけの間隔（PixelAspectRatio）は mm として読まない（pixelAspect に分ける）。
  const cal = calibratedSpacingOf(plane);
  const rowPixelSpacing: number | undefined = cal ? cal.row : plane.rowPixelSpacing && !isAspectOnly(plane) ? plane.rowPixelSpacing : undefined;
  const columnPixelSpacing: number | undefined = cal ? cal.col : plane.columnPixelSpacing && !isAspectOnly(plane) ? plane.columnPixelSpacing : undefined;
  const pixelAspect = aspectOf(plane) ?? undefined;
  const ipp = toNums(plane.imagePositionPatient);
  const suv = suvForImageId(imageId);

  return {
    modality: series.modality,
    suvScale: suv?.scale,
    suvUnit: suv?.unit,
    suvRef: suv?.ref,
    rows,
    columns,
    rowPixelSpacing,
    columnPixelSpacing,
    pixelAspect,
    sliceThickness: plane.sliceThickness ?? undefined,
    fovWidthMm: columns && columnPixelSpacing ? columns * columnPixelSpacing : undefined,
    fovHeightMm: rows && rowPixelSpacing ? rows * rowPixelSpacing : undefined,
    rescaleSlope: modalityLut.rescaleSlope ?? undefined,
    rescaleIntercept: modalityLut.rescaleIntercept ?? undefined,
    rescaleType: typeof modalityLut.rescaleType === "string" ? modalityLut.rescaleType : undefined,
    modalityLut: modalityLutOf(imageId) ?? undefined,
    windowCenter: firstNumber(voi.windowCenter),
    windowWidth: firstNumber(voi.windowWidth),
    bitsAllocated: pixel.bitsAllocated,
    bitsStored: pixel.bitsStored,
    pixelRepresentation: pixel.pixelRepresentation,
    photometricInterpretation: pixel.photometricInterpretation,
    hasOrientation: Array.isArray(plane.imageOrientationPatient) && plane.imageOrientationPatient.length >= 6,
    imagePositionPatient: ipp ? [ipp[0], ipp[1], ipp[2]] : undefined,
    // XA/XRF はどの経路で mm/px が決まったかを併記する（幾何近似なのか装置校正なのか）。
    xaCalibration: calibrationForImageId(imageId) ?? undefined,
  };
}

/** スライス方向ボクセル奥行きの導出元。 */
export type SliceSpacingSource = "iop-ipp" | "spacingBetweenSlices" | "sliceThickness" | "default";

function vsub(a: number[], b: number[]): number[] {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
function vcross(a: number[], b: number[]): number[] {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function vdot(a: number[], b: number[]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function toNums(a: unknown): number[] | undefined {
  if (!Array.isArray(a) || a.length < 3) return undefined;
  const n = a.slice(0, 3).map((v) => Number(v));
  return n.every((v) => Number.isFinite(v)) ? n : undefined;
}

/** wadouri のキャッシュ済データセットから SpacingBetweenSlices(0018,0088) を読む。 */
function spacingBetweenSlicesOf(imageId: string): number | undefined {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const wadouri = (dicomImageLoader as any).wadouri;
    const { url } = wadouri.parseImageId(imageId);
    const ds = wadouri.dataSetCacheManager.get(url);
    const v = geometrySourceOf(ds, imageId, "x00180088")?.floatString?.("x00180088");
    return typeof v === "number" && v > 0 ? v : undefined;
  } catch {
    return undefined;
  }
}

/**
 * スライス方向のボクセル奥行き(mm)を求める。
 *
 * <ul>
 *   <li>スライス 1 枚: SpacingBetweenSlices（優先）＞ SliceThickness ＞ 1mm。</li>
 *   <li>2 枚以上: 隣接 2 スライスの IOP/IPP から面間距離を計算。
 *       IOP/IPP が無ければ SpacingBetweenSlices ＞ SliceThickness ＞ 1mm にフォールバック。</li>
 * </ul>
 */
export async function computeSliceSpacing(
  displayedImageId: string,
  seriesImageIds: string[] | undefined,
  sliceThickness: number | undefined,
): Promise<{ spacing: number; source: SliceSpacingSource }> {
  const fallback = (): { spacing: number; source: SliceSpacingSource } => {
    const sbs = spacingBetweenSlicesOf(displayedImageId);
    if (sbs !== undefined) return { spacing: sbs, source: "spacingBetweenSlices" };
    if (sliceThickness && sliceThickness > 0) return { spacing: sliceThickness, source: "sliceThickness" };
    return { spacing: 1, source: "default" };
  };

  if (!seriesImageIds || seriesImageIds.length <= 1) {
    return fallback();
  }

  try {
    const id0 = seriesImageIds[0];
    const id1 = seriesImageIds[1];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const plane = (id: string): any => metaData.get("imagePlaneModule", id);
    if (!plane(id1)?.imagePositionPatient) {
      await imageLoader.loadAndCacheImage(id1); // 隣接スライスのメタを揃える
    }
    const p0 = plane(id0);
    const p1 = plane(id1);
    const ipp0 = toNums(p0?.imagePositionPatient);
    const ipp1 = toNums(p1?.imagePositionPatient);
    const rowCos = toNums(p0?.rowCosines);
    const colCos = toNums(p0?.columnCosines);
    if (ipp0 && ipp1 && rowCos && colCos) {
      const normal = vcross(rowCos, colCos);
      const dist = Math.abs(vdot(vsub(ipp1, ipp0), normal)); // 面の法線方向に投影した距離
      if (Number.isFinite(dist) && dist > 1e-4) {
        return { spacing: dist, source: "iop-ipp" };
      }
    }
  } catch {
    /* フォールバックへ */
  }
  return fallback();
}

/** カーソル位置のサンプル値。 */
export interface PixelSample {
  /** 画像内インデックス(列, 行) 整数（表示用） */
  i: number;
  j: number;
  /** 画像(OffScreen)座標 連続値（サブピクセル, 小数表示用） */
  fx: number;
  fy: number;
  /** カラー画像か */
  color: boolean;
  /** カラー時の RGB（0–255 など格納値そのまま） */
  rgb?: [number, number, number];
  /** グレースケール時の格納値（生ピクセル値。符号付/符号なし・8/16bit いずれも typed array が正しい型） */
  stored?: number;
  /** グレースケール時のモダリティ値（CT なら HU）。Rescale 適用後。 */
  modalityValue?: number;
  /** SUV 校正済み(PET)のときの SUV 値（= modalityValue × suvScale）。 */
  suvValue?: number;
}

/**
 * canvas 座標のピクセル値を取り出す。範囲外は null。
 *
 * <p>scalarData は Cornerstone が信号の符号・ビット深度に応じた typed array
 * （Uint8/Int8/Uint16/Int16/Float32）で保持するため、<b>グレースケールは符号付/符号なし・
 * 8/16bit いずれもそのまま読めば正しい</b>。コンポーネント数で grayscale/color を分岐する。
 * グレースケールは GPU 側 Modality LUT のため scalarData は「格納値」。preScale 済みなら
 * モダリティ値なので二重適用しない。
 */
export function sampleAtCanvas(
  viewport: Types.IStackViewport,
  canvas: [number, number],
  info: ImageInfo,
): PixelSample | null {
  try {
    const world = viewport.canvasToWorld(canvas);
    // getImageData の戻りは版差があるため any で受ける（scalarData/getScalarData/preScale）。
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const imgData = viewport.getImageData() as any;
    if (!imgData) return null;
    // world→index(連続)。整数は最近傍格子点、連続は OffScreen 座標として保持。
    const cont = csUtils.transformWorldToIndexContinuous(imgData.imageData, world);
    const fx = cont[0];
    const fy = cont[1];
    const i = Math.round(fx);
    const j = Math.round(fy);
    const cols = info.columns ?? imgData.dimensions?.[0] ?? 0;
    const rows = info.rows ?? imgData.dimensions?.[1] ?? 0;
    if (i < 0 || j < 0 || i >= cols || j >= rows) return null;

    const scalarData = imgData.getScalarData ? imgData.getScalarData() : imgData.scalarData;
    if (!scalarData || !cols || !rows) return null;

    // コンポーネント数（grayscale=1, RGB=3, RGBA=4）を scalarData 長から推定。
    const comps = Math.max(1, Math.round(scalarData.length / (cols * rows)));
    const pixelOffset = j * cols + i;

    if (comps >= 3) {
      const o = pixelOffset * comps;
      const rgb: [number, number, number] = [scalarData[o], scalarData[o + 1], scalarData[o + 2]];
      if (rgb.some((v) => v === undefined || Number.isNaN(v))) return null;
      return { i, j, fx, fy, color: true, rgb };
    }

    const stored = scalarData[pixelOffset];
    if (stored === undefined || Number.isNaN(stored)) return null;
    const cal = getModalityCalibration(imgData, viewport.getCurrentImageId(), { suv: false });
    const modalityValue = stored * cal.scale + cal.offset;
    // SUV 校正済み(PET)なら SUV 値も算出（SUV = modalityValue × suvScale）。
    const suvValue = info.suvScale !== undefined ? modalityValue * info.suvScale : undefined;
    return { i, j, fx, fy, color: false, stored, modalityValue, suvValue };
  } catch {
    return null;
  }
}
