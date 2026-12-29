import { describe, expect, it } from "vitest";
import { compareRoiValues } from "./roiCompare";

const roi = (mean: number, unit = "Bq/ml") => ({ mean, unit });

describe("2 つの ROI の比・差・コントラスト", () => {
  it("定義どおりの値を返す", () => {
    const r = compareRoiValues(roi(40), roi(10));
    expect(r.difference).toEqual({ value: 30, reason: null });
    expect(r.ratio).toEqual({ value: 4, reason: null });
    expect(r.weber).toEqual({ value: 3, reason: null });
    expect(r.michelson).toEqual({ value: 0.6, reason: null });
  });

  it("対象が低ければ負", () => {
    const r = compareRoiValues(roi(10), roi(40));
    expect(r.difference.value).toBe(-30);
    expect(r.weber.value).toBe(-0.75);
    expect(r.michelson.value).toBe(-0.6);
  });

  it("参照の平均が 0 なら比と Weber は計算不可（差と Michelson は出る）", () => {
    const r = compareRoiValues(roi(5), roi(0));
    expect(r.ratio).toEqual({ value: null, reason: "reference-zero" });
    expect(r.weber).toEqual({ value: null, reason: "reference-zero" });
    expect(r.difference.value).toBe(5);
    expect(r.michelson.value).toBe(1);
    expect(compareRoiValues(roi(0), roi(0)).michelson.reason).toBe("sum-zero");
  });

  it("負の平均の Michelson、単位違い、値なしは出さない", () => {
    expect(compareRoiValues(roi(50, "HU"), roi(-100, "HU")).michelson.reason).toBe("negative-mean");
    for (const metric of Object.values(compareRoiValues(roi(1, "HU"), roi(1, "SUVbw")))) expect(metric).toEqual({ value: null, reason: "unit-mismatch" });
    for (const metric of Object.values(compareRoiValues(null, roi(1)))) expect(metric.reason).toBe("no-values");
    expect(compareRoiValues(roi(1), roi(NaN)).ratio.reason).toBe("no-values");
  });
});
