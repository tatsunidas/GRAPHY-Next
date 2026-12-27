import { describe, expect, it } from "vitest";

import { voiLutFromDataSet } from "./voiLut";

/** VOI LUT Sequence 1 項目の dicom-parser 風データセット。 */
function ds(o: { first: number; words: number[]; vr?: string; pixelRepresentation?: number; intercept?: string; bigEndian?: boolean }) {
  const bytes = new Uint8Array(o.words.length * 2 + 4);
  o.words.forEach((w, i) => {
    const [lo, hi] = [w & 0xff, w >> 8];
    bytes[4 + 2 * i] = o.bigEndian ? hi : lo;
    bytes[5 + 2 * i] = o.bigEndian ? lo : hi;
  });
  const desc = [o.words.length, o.first & 0xffff, 16];
  return {
    elements: {
      x00283010: {
        items: [{
          dataSet: {
            byteArray: bytes,
            elements: { x00283002: { vr: o.vr }, x00283006: { dataOffset: 4, length: o.words.length * 2 } },
            uint16: (_t: string, i: number) => desc[i],
          },
        }],
      },
    },
    string: (t: string) => (t === "x00020010" ? (o.bigEndian ? "1.2.840.10008.1.2.2" : "1.2.840.10008.1.2.1") : t === "x00281052" ? o.intercept : undefined),
    uint16: (t: string) => (t === "x00280103" ? o.pixelRepresentation : undefined),
  };
}

describe("voiLutFromDataSet", () => {
  it("表を読む（big endian も同じ値）", () => {
    for (const bigEndian of [false, true]) {
      const lut = voiLutFromDataSet(ds({ first: 100, words: [0, 300, 65535], vr: "US", bigEndian }))!;
      expect(lut.firstValueMapped).toBe(100);
      expect([...lut.values]).toEqual([0, 300, 65535]);
    }
  });
  it("先頭の値の符号は VR、無ければ画素の符号か負の切片", () => {
    expect(voiLutFromDataSet(ds({ first: -10, words: [1], vr: "SS" }))!.firstValueMapped).toBe(-10);
    expect(voiLutFromDataSet(ds({ first: -10, words: [1], vr: "US", pixelRepresentation: 1 }))!.firstValueMapped).toBe(65526);
    expect(voiLutFromDataSet(ds({ first: -10, words: [1], pixelRepresentation: 1 }))!.firstValueMapped).toBe(-10);
    expect(voiLutFromDataSet(ds({ first: -10, words: [1], intercept: "-1024" }))!.firstValueMapped).toBe(-10);
    expect(voiLutFromDataSet(ds({ first: -10, words: [1] }))!.firstValueMapped).toBe(65526);
  });
  it("表が無い・空なら null", () => {
    expect(voiLutFromDataSet({ elements: {} })).toBeNull();
    expect(voiLutFromDataSet(undefined)).toBeNull();
    expect(voiLutFromDataSet(ds({ first: 0, words: [], vr: "US" }))).toBeNull();
  });
});
