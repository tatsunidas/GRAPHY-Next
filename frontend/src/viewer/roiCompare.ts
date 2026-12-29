/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 2 つの ROI（対象 t・参照 r）の平均値から作る比・差・コントラスト。St は対象の平均、Sr は参照の平均。
 *
 * - 差: `St − Sr`（値の単位のまま）
 * - 比: `St / Sr`（対象と背景の比。無次元）
 * - Weber コントラスト: `(St − Sr) / Sr`
 * - Michelson コントラスト: `(St − Sr) / (St + Sr)`
 *
 * <p>Weber と Michelson の定義の出典: E. Peli, "Contrast in complex images", J Opt Soc Am A 7(10):2032-2040, 1990。
 * Michelson は本来は最大値と最小値の式。ここでは 2 つの ROI の平均に当て、符号（対象が低ければ負）を残す。
 * 非負の量に対する定義なので、どちらかの平均が負（CT の HU など）なら値を出さない。
 *
 * <p>出せない指標は null と理由を返す。0 や無限大にしない。
 */

export type RoiCompareReason = "no-values" | "unit-mismatch" | "reference-zero" | "sum-zero" | "negative-mean";

export type RoiCompareMetric = { value: number; reason: null } | { value: null; reason: RoiCompareReason };

export interface RoiCompareResult {
  difference: RoiCompareMetric;
  ratio: RoiCompareMetric;
  weber: RoiCompareMetric;
  michelson: RoiCompareMetric;
}

/** ROI の統計のうち、ここで使う分。 */
export interface RoiCompareInput {
  mean: number;
  unit: string;
}

const ok = (value: number): RoiCompareMetric => ({ value, reason: null });
const no = (reason: RoiCompareReason): RoiCompareMetric => ({ value: null, reason });

export function compareRoiValues(
  target: RoiCompareInput | null | undefined,
  reference: RoiCompareInput | null | undefined,
): RoiCompareResult {
  const all = (reason: RoiCompareReason): RoiCompareResult => ({
    difference: no(reason),
    ratio: no(reason),
    weber: no(reason),
    michelson: no(reason),
  });
  if (!target || !reference || !Number.isFinite(target.mean) || !Number.isFinite(reference.mean)) return all("no-values");
  if (target.unit !== reference.unit) return all("unit-mismatch");
  const t = target.mean;
  const r = reference.mean;
  return {
    difference: ok(t - r),
    ratio: r === 0 ? no("reference-zero") : ok(t / r),
    weber: r === 0 ? no("reference-zero") : ok((t - r) / r),
    michelson: t < 0 || r < 0 ? no("negative-mean") : t + r === 0 ? no("sum-zero") : ok((t - r) / (t + r)),
  };
}
