import { describe, expect, it } from "vitest";
import {
  DoubleCalibrationError, MixedUnitsError, applyConversion, commonQuantity, decideUnit, encodeForSave,
  setVolumeQuantity, volumeQuantity, type PixelValues,
} from "./pixelQuantity";

describe("decideUnit", () => {
  it("Rescale Type が最優先。CT は空・US なら HU", () => {
    expect(decideUnit({ modality: "CT", rescaleType: "mg/ml" })).toMatchObject({ unit: "mg/ml", unitBasis: "rescaleType" });
    expect(decideUnit({ modality: "CT" })).toMatchObject({ unit: "HU", unitBasis: "ctDefault" });
    expect(decideUnit({ modality: "CT", rescaleType: "US" })).toMatchObject({ unit: "HU" });
  });
  it("PET・NM は Units。無ければ不明（推測しない）", () => {
    expect(decideUnit({ modality: "PT", units: "BQML" })).toMatchObject({ unit: "BQML", unitBasis: "units" });
    expect(decideUnit({ modality: "PT", units: "GML" })).toMatchObject({ unit: "GML" });
    expect(decideUnit({ modality: "NM", units: "CNTS" })).toMatchObject({ unit: "CNTS" });
    expect(decideUnit({ modality: "PT" })).toMatchObject({ unit: "", unitBasis: "unknown" });
    expect(decideUnit({ modality: "MR", units: "BQML" })).toMatchObject({ unit: "", unitBasis: "unknown" });
  });
});

describe("commonQuantity と体積の登録", () => {
  const q = (unit: string) => decideUnit({ modality: "MR", rescaleType: unit });
  it("同じ単位はそのまま、不明が混ざれば全体を不明にする", () => {
    expect(commonQuantity([q("ms"), q("ms")]).unit).toBe("ms");
    expect(commonQuantity([q("ms"), q("")]).unit).toBe("");
  });
  it("2 種類の単位は作らない。体積は表示を止めず、保存で止まる", () => {
    expect(() => commonQuantity([q("ms"), q("s")])).toThrow(MixedUnitsError);
    expect(() => setVolumeQuantity("v:mixed", [q("ms"), q("s")])).not.toThrow();
    expect(() => volumeQuantity("v:mixed")).toThrow(MixedUnitsError);
    expect(volumeQuantity("v:none").unit).toBe("");
  });
});

describe("applyConversion（二重の校正を防ぐ）", () => {
  const values: PixelValues<"modality"> = { stage: "modality", data: Float32Array.of(1000, 2000), quantity: decideUnit({ modality: "PT", units: "BQML" }) };
  it("モダリティ値に 1 回だけ掛ける", () => {
    const suv = applyConversion(values, 0.001, "SUVbw");
    expect(Array.from(suv.data)).toEqual([1, 2]);
    expect(suv).toMatchObject({ stage: "converted", quantity: { unit: "SUVbw", unitBasis: "conversion" } });
    expect(Array.from(values.data)).toEqual([1000, 2000]);
    // 換算値をもう一度換算すると、型でも実行時でも止まる。
    // @ts-expect-error 換算値は渡せない
    expect(() => applyConversion(suv, 0.001, "SUVbw")).toThrow(DoubleCalibrationError);
  });
});

describe("encodeForSave", () => {
  const restore = (e: ReturnType<typeof encodeForSave>, f = 0) => Array.from(e.frames[f], (s) => s * e.rescaleSlope + e.rescaleIntercept);
  it("整数の CT は係数 1・0 で値そのまま（従来と同じ）", () => {
    const e = encodeForSave([Float32Array.of(-1000, 0, 40, 3000)], decideUnit({ modality: "CT" }), { integralSource: true });
    expect([e.rescaleSlope, e.rescaleIntercept, e.rescaleType]).toEqual([1, 0, "HU"]);
    expect(Array.from(e.frames[0])).toEqual([-1000, 0, 40, 3000]);
  });
  it("整数の元を補間した小数は整数へ丸め、入力は書き換えない", () => {
    const input = Float32Array.of(0.4, 1.6);
    expect(Array.from(encodeForSave([input], decideUnit({ modality: "CT" }), { integralSource: true }).frames[0])).toEqual([0, 2]);
    expect(input[0]).toBeCloseTo(0.4);
  });
  it("32767 超と小数は、係数の半分以内で戻る。全フレームで 1 組の係数", () => {
    const e = encodeForSave([Float32Array.of(2.5, 50002.5), Float32Array.of(100.25)], decideUnit({ modality: "PT", units: "BQML" }));
    expect(e.rescaleType).toBe("BQML");
    const tol = e.rescaleSlope / 2 + 1e-9;
    [2.5, 50002.5].forEach((v, i) => expect(Math.abs(restore(e)[i] - v)).toBeLessThanOrEqual(tol));
    expect(Math.abs(restore(e, 1)[0] - 100.25)).toBeLessThanOrEqual(tol);
  });
  it("NaN は指定した背景で埋め、埋めた値をパディングとして返す", () => {
    const e = encodeForSave([Float32Array.of(NaN, 10)], decideUnit({ modality: "CT" }), { background: -1000 });
    expect(Array.from(e.frames[0])).toEqual([-1000, 10]);
    expect(e.pixelPaddingValue).toBe(-1000);
  });
  it("単位が不明なら書かない（backend が元の画像から決める）", () => {
    expect(encodeForSave([Float32Array.of(1)], decideUnit({ modality: "MR" })).rescaleType).toBeNull();
  });
});
