import { describe, expect, it } from "vitest";
import { autoWindowOrFlat, autoWindowFromScalars } from "./autoWindow";
import { autoWindowLevel, fusionDefaultWindow } from "./fusionEngine";

const values = Float32Array.from({ length: 1001 }, (_, i) => i);
const tag = { windowCenter: [300], windowWidth: [200] };

describe("fusionDefaultWindow（融合の前景の初期の窓）", () => {
  it("SUV 4 種は 0〜7", () => {
    for (const type of ["bw", "sul-james", "sul-janma", "bsa"]) {
      expect(fusionDefaultWindow(tag, { type, scale: 0.001 }, values)).toEqual({ center: 3.5, width: 7 });
    }
  });
  it("校正なしは DICOM の窓（タグが配列でも読む）", () => {
    expect(fusionDefaultWindow(tag, undefined, values)).toEqual({ center: 300, width: 200 });
  });
  it("SUV 以外の校正は、DICOM の窓に同じ係数を掛ける", () => {
    expect(fusionDefaultWindow(tag, { type: "pid", scale: 2 }, values)).toEqual({ center: 600, width: 400 });
  });
  it("DICOM の窓が無い・値とまったく交わらないときは分布から", () => {
    const auto = autoWindowLevel(values);
    expect(fusionDefaultWindow({}, undefined, values)).toEqual(auto);
    expect(fusionDefaultWindow(undefined, undefined, values)).toEqual(auto);
    expect(fusionDefaultWindow({ windowCenter: 9000, windowWidth: 10 }, undefined, values)).toEqual(auto);
  });
  it("背景だけの一様なスライスでは DICOM の窓を捨てない", () => {
    expect(fusionDefaultWindow(tag, undefined, new Float32Array(16))).toEqual({ center: 300, width: 200 });
    expect(fusionDefaultWindow(tag, undefined, Float32Array.from([NaN]))).toEqual({ center: 300, width: 200 });
  });
});

describe("autoWindowOrFlat", () => {
  it("幅があれば分布から、一様ならその値を中心にした最小の幅（小さい値域も潰さない）", () => {
    expect(autoWindowOrFlat(values)).toEqual(autoWindowFromScalars(values));
    expect(autoWindowOrFlat([7, 7])).toEqual({ center: 7, width: 1 });
    const adc = autoWindowOrFlat([0.0001, 0.0009])!;
    expect(adc.width).toBeCloseTo(0.0008, 9);
  });
  it("有限の値が無ければ null（融合は 400 幅）", () => {
    expect(autoWindowOrFlat([NaN])).toBeNull();
    expect(autoWindowLevel(Float32Array.from([NaN]))).toEqual({ center: 0, width: 400 });
  });
  it("間引いた標本から外れる少数の値も拾う（まばらなマスク）", () => {
    const sparse = new Float32Array(5_000_000);
    sparse[1] = 1;
    expect(autoWindowFromScalars(sparse)).toEqual({ center: 0.5, width: 1 });
  });
});
