/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * Modality LUT Sequence (0028,3000): 格納値を表で出力値にする画像（Rescale Slope/Intercept を持たない）の変換。
 *
 * <p>画像の読み込みの入口（{@code xaLoaderGuard.ts}）で表を当て、画素・最小最大・初期の窓を出力値にして
 * {@code preScale.scaled} を立てる。以降の 2D・MPR・ROI・プラグインは「変換済みの画像」として同じ値を読む
 * （{@code pixelCalibration.ts} は係数 1・0 を返すので二重には当たらない）。
 *
 * <p>当てない場合は理由を {@link ModalityLutState} に残し、画面に出す。
 */
import { metaData, utilities } from "@cornerstonejs/core";
import { lookupLut, parseLut, type LookupTable } from "./lutTable";

/**
 * 当てない理由。
 * - `xa`: XA・XRF（DSA の入力を変えない）
 * - `rescale`: Rescale Slope/Intercept もある（Rescale を使う）
 * - `invalid`: 表の宣言が壊れている・画素が整数でない・カラー
 * - `noData`: LUT Data が無い・足りない
 */
export type ModalityLutReason = "xa" | "rescale" | "invalid" | "noData";

export interface ModalityLutState {
  /** 表を当てたか。 */
  readonly applied: boolean;
  /** Modality LUT Type (0028,3004) の値。 */
  readonly type: string;
  /** 出力値の単位の表示。無指定は空。 */
  readonly unit: string;
  readonly reason?: ModalityLutReason;
  /** 当てた表。 */
  readonly lut?: LookupTable;
}

/** Modality LUT Type → 単位の表示。光学濃度の表の値は OD の 1000 倍（値は表のまま）。"US" は「未指定」。 */
export function modalityLutUnit(type: string | undefined): string {
  const t = (type ?? "").trim();
  const upper = t.toUpperCase();
  if (upper === "" || upper === "US") return "";
  return upper === "OD" ? "OD×1000" : t;
}

export interface ModalityLutFacts {
  sopClassUid?: string;
  modality?: string;
  samplesPerPixel?: number;
  hasRescale: boolean;
  signed: boolean;
  type?: string;
  descriptor: readonly (number | undefined)[] | null;
  data: Uint8Array | null;
}

function isProjectionXray(sopClassUid: string | undefined, modality: string | undefined): boolean {
  const m = (modality ?? "").trim().toUpperCase();
  return (sopClassUid ?? "").startsWith("1.2.840.10008.5.1.4.1.1.12.") || m === "XA" || m === "XRF" || m === "RF";
}

/** この画像に表を当てるか、当てないなら理由。 */
export function decideModalityLut(f: ModalityLutFacts): ModalityLutState {
  const type = (f.type ?? "").trim();
  const base = { type, unit: modalityLutUnit(type) };
  const skip = (reason: ModalityLutReason): ModalityLutState => ({ ...base, applied: false, reason });
  if (isProjectionXray(f.sopClassUid, f.modality)) return skip("xa");
  if (f.hasRescale) return skip("rescale");
  if ((f.samplesPerPixel ?? 1) !== 1) return skip("invalid");
  const parsed = parseLut(f.descriptor, f.data, f.signed);
  if (!parsed.ok) return skip(parsed.error === "descriptor" ? "invalid" : "noData");
  return { ...base, applied: true, lut: parsed.lut };
}

/** 画素に表を当てた配列と、その最小・最大。型は出力値が入る最小のもの（表の出力は 0..65535）。 */
export function mapThroughLut(px: ArrayLike<number>, lut: LookupTable): { data: Uint8Array | Uint16Array; min: number; max: number } {
  const wide = new Uint16Array(px.length);
  let min = 0xffff;
  let max = 0;
  for (let i = 0; i < px.length; i++) {
    const v = lookupLut(lut, px[i]);
    wide[i] = v;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  if (!px.length) min = 0;
  return { data: max > 255 ? wide : new Uint8Array(wide), min, max };
}

const states = new Map<string, ModalityLutState>();

/** 読み込んだことのある画像の、Modality LUT の扱い。表を持たない画像・未読み込みは null。 */
export function modalityLutOf(imageId: string): ModalityLutState | null {
  return states.get(imageId) ?? null;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
const BIG_ENDIAN_TRANSFER_SYNTAX = "1.2.840.10008.1.2.2";

/** dicom-parser のデータセットから判定の材料を読む。Modality LUT Sequence が無ければ null。 */
export function modalityLutFactsOf(ds: any): ModalityLutFacts | null {
  const item = ds?.elements?.x00283000?.items?.[0]?.dataSet;
  if (!item) return null;
  const element = item.elements?.x00283006;
  let data: Uint8Array | null = null;
  if (element && element.length > 0) {
    data = item.byteArray.subarray(element.dataOffset, element.dataOffset + element.length) as Uint8Array;
    if (ds.string("x00020010") === BIG_ENDIAN_TRANSFER_SYNTAX) {
      const swapped = new Uint8Array(data.length);
      for (let i = 0; i + 1 < data.length; i += 2) {
        swapped[i] = data[i + 1];
        swapped[i + 1] = data[i];
      }
      data = swapped;
    }
  }
  return {
    sopClassUid: ds.string("x00080016"),
    modality: ds.string("x00080060"),
    samplesPerPixel: ds.uint16("x00280002"),
    hasRescale: Boolean(ds.elements.x00281052?.length || ds.elements.x00281053?.length),
    signed: ds.uint16("x00280103") === 1,
    type: item.string("x00283004"),
    descriptor: item.elements?.x00283002 ? [0, 1, 2].map((i) => item.uint16("x00283002", i)) : null,
    data,
  };
}

/** 読み込んだ直後の画像に表を当てる（画像を書き換える）。1 回の読み込みにつき 1 回だけ呼ぶ。 */
export function applyModalityLut(imageId: string, image: any): void {
  const facts = modalityLutFactsOf(image?.data);
  if (!facts) return;
  let state = decideModalityLut(facts);
  const px = image.getPixelData?.();
  if (state.applied && (image.color || !px || px instanceof Float32Array)) {
    state = { type: state.type, unit: state.unit, applied: false, reason: "invalid" };
  }
  states.set(imageId, state);
  // 上流が控える表は使わない（CPU 描画で二重に当たる・読み取りも異なる）。
  image.modalityLUT = undefined;
  if (!state.applied || !state.lut) return;

  const { data, min, max } = mapThroughLut(px, state.lut);
  const preScale = {
    enabled: true,
    scaled: true,
    scalingParameters: { rescaleSlope: 1, rescaleIntercept: 0, modality: facts.modality },
  };
  if (image.imageFrame) {
    Object.assign(image.imageFrame, { pixelData: data, pixelDataLength: data.length, smallestPixelValue: min, largestPixelValue: max, preScale });
  }
  image.getPixelData = () => data;
  image.voxelManager = utilities.VoxelManager.createImageVoxelManager({
    scalarData: data,
    width: image.columns,
    height: image.rows,
    numberOfComponents: 1,
  });
  image.dataType = data.constructor.name;
  image.sizeInBytes = data.byteLength;
  image.minPixelValue = min;
  image.maxPixelValue = max;
  image.slope = 1;
  image.intercept = 0;
  image.preScale = preScale;
  // DICOM の窓は Modality LUT の出力の値なのでそのまま。無いときは読み込み部品が格納値から作っているので作り直す。
  if (!image.data.elements.x00281050 || !image.data.elements.x00281051) {
    const window = utilities.windowLevel.toWindowLevel(min, max);
    image.windowWidth = window.windowWidth;
    image.windowCenter = window.windowCenter;
  }
}

interface LoadObject {
  promise: Promise<unknown>;
}

/** 画像の読み込みに Modality LUT の適用を足す。読み込みの結果の器（cancel・decache の口）はそのまま返す。 */
export function withModalityLut<L extends (imageId: string, options?: unknown) => LoadObject>(load: L): L {
  return ((imageId: string, options?: unknown) => {
    const result = load(imageId, options);
    result.promise = result.promise.then((image) => {
      applyModalityLut(imageId, image);
      return image;
    });
    return result;
  }) as L;
}

/**
 * 表を当てた画像の `modalityLutModule`: Rescale は持たず、単位（RescaleType の位置）は Modality LUT Type から。
 * 単位の読み手（画像情報・ROI 統計・ThickSlab・断面）はここを通る。
 */
export function registerModalityLutProvider(): void {
  metaData.addProvider((type: string, imageId: unknown) => {
    if (type !== "modalityLutModule" || typeof imageId !== "string") return undefined;
    const state = states.get(imageId);
    if (!state?.applied) return undefined;
    return { rescaleSlope: undefined, rescaleIntercept: undefined, rescaleType: state.unit || undefined };
  }, 10000);
}

/** 状態を忘れる（テスト用）。 */
export function clearModalityLutStates(): void {
  states.clear();
}
