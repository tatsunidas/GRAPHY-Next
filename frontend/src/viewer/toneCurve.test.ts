import { describe, expect, it } from "vitest";

import type { LookupTable } from "./lutTable";
import {
  convertRange, dicomTone, lutOutputMax, rangeConvention, resolveTone, sigmoidNodes, sigmoidUnit, toneGray,
  voiLutDomain, voiLutNodes, voiLutUnit, volumeToneNodes, type ToneChoice, type ToneFacts,
} from "./toneCurve";
import { windowFromRange } from "./voiFunction";

const facts = (p: Partial<ToneFacts> = {}): ToneFacts => ({ fn: "LINEAR", hasLut: false, hasWindow: true, locked: false, ...p });
const lut: LookupTable = { firstValueMapped: -10, bitsPerEntry: 12, values: Uint16Array.from([0, 100, 2000, 4095]) };

describe("階調の選び方", () => {
  it("画像の指定: 窓と表の両方があれば窓、表しか無ければ表", () => {
    expect(dicomTone(facts())).toBe("linear");
    expect(dicomTone(facts({ fn: "SIGMOID" }))).toBe("sigmoid");
    expect(dicomTone(facts({ fn: "LINEAR_EXACT" }))).toBe("linear");
    expect(dicomTone(facts({ hasLut: true }))).toBe("linear");
    expect(dicomTone(facts({ hasLut: true, hasWindow: false }))).toBe("voilut");
    expect(dicomTone(facts({ hasWindow: false }))).toBe("linear");
    expect(dicomTone(facts({ fn: "SIGMOID", hasLut: true }))).toBe("sigmoid");
  });
  it("選択: 固定中は線形、表の無い画像の voilut は画像の指定", () => {
    const all: ToneChoice[] = ["dicom", "linear", "sigmoid", "voilut"];
    for (const c of all) expect(resolveTone(c, facts({ fn: "SIGMOID", hasLut: true, locked: true }))).toBe("linear");
    expect(resolveTone("dicom", facts({ fn: "SIGMOID" }))).toBe("sigmoid");
    expect(resolveTone("voilut", facts({ fn: "SIGMOID" }))).toBe("sigmoid");
    expect(resolveTone("voilut", facts({ hasLut: true }))).toBe("voilut");
    expect(resolveTone("linear", facts({ fn: "SIGMOID" }))).toBe("linear");
    expect(resolveTone("sigmoid", facts())).toBe("sigmoid");
  });
});

describe("範囲の約束", () => {
  it("SIGMOID だけ違い、直しても窓は変わらない", () => {
    expect(rangeConvention("sigmoid")).toBe("SIGMOID");
    expect(rangeConvention("voilut")).toBe("LINEAR");
    const r = { lower: -160, upper: 240 };
    expect(convertRange(r, "linear", "voilut")).toBe(r);
    const s = convertRange(r, "linear", "sigmoid");
    expect(s).toEqual({ lower: -160, upper: 239 });
    expect(windowFromRange(s, "SIGMOID")).toEqual({ center: 40, width: 400 });
    expect(convertRange(s, "sigmoid", "linear")).toEqual(r);
  });
});

describe("SIGMOID", () => {
  it("中心で 0.5、単調、点対称", () => {
    expect(sigmoidUnit(40, 40, 400)).toBe(0.5);
    let prev = -1;
    for (let v = -1000; v <= 1000; v += 7) {
      const y = sigmoidUnit(v, 40, 400);
      expect(y).toBeGreaterThan(prev);
      expect(y + sigmoidUnit(80 - v, 40, 400)).toBeCloseTo(1, 12);
      prev = y;
    }
    expect(sigmoidUnit(1, 0, 0)).toBe(1);
  });
  it("節点は式の上にあり、x が増える", () => {
    const n = sigmoidNodes(40, 400);
    expect(n.length).toBe(4096);
    for (let i = 0; i < 1024; i++) {
      expect(n[i * 4 + 1]).toBeCloseTo(sigmoidUnit(n[i * 4], 40, 400), 10);
      if (i) expect(n[i * 4]).toBeGreaterThan(n[i * 4 - 4]);
    }
  });
});

describe("VOI LUT", () => {
  it("宣言のビット数で 0..1、区間の外は両端", () => {
    expect(lutOutputMax(lut)).toBe(4095);
    expect(voiLutUnit(lut, -999)).toBe(0);
    expect(voiLutUnit(lut, -9)).toBeCloseTo(100 / 4095, 12);
    expect(voiLutUnit(lut, 999)).toBe(1);
    expect(voiLutUnit({ firstValueMapped: 0, bitsPerEntry: 8, values: Uint16Array.from([1000]) }, 0)).toBe(1);
  });
  it("入力の区間と節点。項目 1 つでも幅を持つ", () => {
    expect(voiLutDomain(lut)).toEqual({ lower: -10, upper: -7 });
    const one: LookupTable = { firstValueMapped: 5, bitsPerEntry: 8, values: Uint16Array.from([255]) };
    expect(voiLutDomain(one)).toEqual({ lower: 5, upper: 6 });
    expect(voiLutNodes(one)).toEqual([5, 1, 1, 1, 6, 1, 1, 1]);
    const n = voiLutNodes(lut);
    expect([n[0], n[4], n[8], n[12]]).toEqual([-10, -9, -8, -7]);
    expect(n[9]).toBeCloseTo(2000 / 4095, 12);
  });
});

describe("焼き込みとボリュームの節点", () => {
  it("toneGray は式・表の値。SUV は表の入力の単位へ戻す", () => {
    expect(toneGray({ kind: "sigmoid" }, 40, 40, 400)).toBe(127.5);
    expect(toneGray({ kind: "voilut", lut }, -8, 0, 0)).toBeCloseTo((255 * 2000) / 4095, 9);
    expect(toneGray({ kind: "voilut", lut, scale: 2 }, -16, 0, 0)).toBeCloseTo((255 * 2000) / 4095, 9);
  });
  it("線形は null。表は窓が表の区間のときだけ", () => {
    expect(volumeToneNodes(null, 0, 1)).toBeNull();
    expect(volumeToneNodes({ kind: "sigmoid" }, 40, 400)).toEqual(sigmoidNodes(40, 400));
    expect(volumeToneNodes({ kind: "voilut", lut }, -8.5, 3)).toEqual(voiLutNodes(lut));
    expect(volumeToneNodes({ kind: "voilut", lut }, -8, 3)).toBeNull();
    expect(volumeToneNodes({ kind: "voilut", lut }, -8.5, 4)).toBeNull();
    const scaled = volumeToneNodes({ kind: "voilut", lut, scale: 2 }, -17, 6)!;
    expect([scaled[0], scaled[12]]).toEqual([-20, -14]);
  });
});
