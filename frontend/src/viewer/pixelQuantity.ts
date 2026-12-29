/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 画素の値が「何の量か」を、値と一緒に扱うための型と、派生画像を保存する唯一の入口。
 *
 * <p>画素値は 3 つの段階を進む。格納値 →（Rescale / Modality LUT を 1 回）→ モダリティ値（HU・Bq/mL など）
 * →（SUV などの係数を 1 回）→ 換算値。段階を型と実行時の両方で区別し、二重に校正できないようにする。
 *
 * <p>単位は推測しない。分からなければ空文字（不明）のままにする。
 */
import { finishSlice } from "./reconValues";
import { encodeFrames } from "./derivedSeriesEncode";

/** 単位を何から決めたか。 */
export type UnitBasis = "rescaleType" | "units" | "ctDefault" | "conversion" | "declared" | "unknown";

export interface PixelQuantity {
  modality: string;
  /** 不明は空文字。 */
  unit: string;
  unitBasis: UnitBasis;
}

/** 画素の段階。格納値はファイルから読んだままの数で、量ではないので {@link PixelValues} にしない。 */
export type PixelStage = "modality" | "converted";

export interface PixelValues<S extends PixelStage = PixelStage> {
  readonly stage: S;
  readonly data: Float32Array;
  readonly quantity: PixelQuantity;
}

/** 校正済みの値をもう一度校正しようとした。 */
export class DoubleCalibrationError extends Error {
  constructor(stage: string, expected: string) {
    super(`pixel values are already calibrated: stage "${stage}", expected "${expected}"`);
    this.name = "DoubleCalibrationError";
  }
}

/** 1 つの体積・派生画像の中で、画素値の単位が混ざっている。 */
export class MixedUnitsError extends Error {
  constructor(readonly units: string[]) {
    super(`mixed pixel units: ${units.join(", ")}`);
    this.name = "MixedUnitsError";
  }
}

/**
 * 単位を決める。順は Rescale Type（Modality LUT のある画像は Modality LUT Type が同じ位置に入る）→
 * CT は HU → PET・NM は Units → 不明。Rescale Type の "US" は「未指定」で、単位ではない。
 */
export function decideUnit(facts: {
  modality?: string | null;
  rescaleType?: string | null;
  units?: string | null;
}): PixelQuantity {
  const modality = (facts.modality ?? "").trim().toUpperCase();
  const type = (facts.rescaleType ?? "").trim();
  if (type && type.toUpperCase() !== "US") return { modality, unit: type, unitBasis: "rescaleType" };
  if (modality === "CT") return { modality, unit: "HU", unitBasis: "ctDefault" };
  const units = (facts.units ?? "").trim();
  if (units && (modality === "PT" || modality === "NM")) return { modality, unit: units, unitBasis: "units" };
  return { modality, unit: "", unitBasis: "unknown" };
}

/**
 * 複数の画像の量を 1 つにまとめる。分かっている単位が 2 種類以上なら {@link MixedUnitsError}。
 * 不明が混ざるときは、全体を不明にする（一部の単位を全体に当てはめない）。
 */
export function commonQuantity(list: readonly PixelQuantity[]): PixelQuantity {
  const units = [...new Set(list.map((q) => q.unit).filter((u) => u !== ""))];
  if (units.length > 1) throw new MixedUnitsError(units);
  const known = list.find((q) => q.unit !== "");
  if (known && list.every((q) => q.unit !== "")) return known;
  return { modality: list[0]?.modality ?? "", unit: "", unitBasis: "unknown" };
}

/** モダリティ値 → 換算値（SUV など）。換算値を渡すと、型でも実行時でも止まる。 */
export function applyConversion(values: PixelValues<"modality">, factor: number, unit: string): PixelValues<"converted"> {
  if (values.stage !== "modality") throw new DoubleCalibrationError(values.stage, "modality");
  if (!(Number.isFinite(factor) && factor > 0)) throw new Error("conversion factor must be a positive finite number");
  const data = new Float32Array(values.data.length);
  for (let i = 0; i < data.length; i++) data[i] = values.data[i] * factor;
  return { stage: "converted", data, quantity: { ...values.quantity, unit, unitBasis: "conversion" } };
}

// ── 体積の量の登録 ──────────────────────────────────────────────
// 体積を組んだ所（元の画像が分かる所）で登録し、体積から作り直して保存する側が参照する。
const volumeQuantities = new Map<string, PixelQuantity | MixedUnitsError>();

export function setVolumeQuantity(volumeId: string, parts: readonly PixelQuantity[]): void {
  try {
    volumeQuantities.set(volumeId, commonQuantity(parts));
  } catch (e) {
    // 表示は続ける。保存するときに理由を出して止める。
    if (e instanceof MixedUnitsError) volumeQuantities.set(volumeId, e);
    else throw e;
  }
}

/**
 * 登録した量。登録の無い体積は単位が不明。
 * @throws {@link MixedUnitsError} 単位が混ざっている体積
 */
export function volumeQuantity(volumeId: string): PixelQuantity {
  const q = volumeQuantities.get(volumeId);
  if (q instanceof MixedUnitsError) throw q;
  return q ?? { modality: "", unit: "", unitBasis: "unknown" };
}

// ── 保存 ────────────────────────────────────────────────────────
export interface EncodedSave {
  /** 16bit の画素（入力と同じ順）。 */
  frames: Int16Array[];
  /** `値 = 画素 × rescaleSlope + rescaleIntercept`。 */
  rescaleSlope: number;
  rescaleIntercept: number;
  /** 単位。null は「backend が元の画像から決める」。 */
  rescaleType: string | null;
  pixelPaddingValue: number | null;
}

/**
 * モダリティ値を、派生シリーズ（16bit ＋ Rescale）の画素にする。画素・係数・単位を分けずに返す。
 * 値が整数で 16bit に収まるときは係数 1・0（値をそのまま入れる）。
 *
 * @param opts.integralSource 元の値がすべて整数（CT の HU など）。補間した結果も整数へ丸める。
 * @param opts.background NaN（データ無し）を埋める値。
 */
export function encodeForSave(
  frames: Float32Array[],
  quantity: Pick<PixelQuantity, "unit">,
  opts: { integralSource?: boolean; background?: number } = {},
): EncodedSave {
  const finished = opts.integralSource ? frames.map((f) => finishSlice(f.slice(), true)) : frames;
  const e = encodeFrames(finished, opts.background);
  return {
    frames: e.frames,
    rescaleSlope: e.slope,
    rescaleIntercept: e.intercept,
    rescaleType: quantity.unit || null,
    pixelPaddingValue: e.paddingStored,
  };
}
