/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";
import { buildLabelLut } from "./cinematicLabelLut";

function baseLut(): Uint8Array {
  const a = new Uint8Array(256 * 4);
  for (let v = 0; v < 256; v++) {
    a[v * 4] = v;
    a[v * 4 + 1] = 255 - v;
    a[v * 4 + 2] = 40;
    a[v * 4 + 3] = v; // 不透明度は段と同じ
  }
  return a;
}

describe("buildLabelLut", () => {
  it("層の色は ROI の色、不透明度は元の不透明度 × 倍率", () => {
    const lut = buildLabelLut(baseLut(), [{ color: [1, 0, 0], opacity: 0.5, visible: true }, { color: [0, 0.5, 1], opacity: 1, visible: true }], false);
    expect(lut.length).toBe(256 * 4 * 2);
    for (const v of [0, 1, 100, 255]) {
      expect(Array.from(lut.subarray(v * 4, v * 4 + 4))).toEqual([255, 0, 0, Math.round(v * 0.5)]);
      const o = 1024 + v * 4;
      expect(Array.from(lut.subarray(o, o + 4))).toEqual([0, 128, 255, v]);
    }
  });

  it("可視を外した ROI の層は、どの ROI でもない所と同じ（元のまま）", () => {
    const base = baseLut();
    const lut = buildLabelLut(base, [{ color: [1, 0, 0], opacity: 1, visible: false }], false);
    expect(Array.from(lut)).toEqual(Array.from(base));
  });

  it("［消す］では、可視を外した ROI の層の不透明度が 0", () => {
    const lut = buildLabelLut(baseLut(), [{ color: [1, 0, 0], opacity: 1, visible: false }, { color: [0, 1, 0], opacity: 1, visible: true }], true);
    for (let v = 0; v < 256; v++) expect(lut[v * 4 + 3]).toBe(0);
    expect(lut[1024 + 200 * 4 + 3]).toBe(200); // 見えている ROI は消えない
  });

  it("倍率は 0..1 に収める", () => {
    const lut = buildLabelLut(baseLut(), [{ color: [2, -1, 0.5], opacity: 3, visible: true }], false);
    expect(Array.from(lut.subarray(255 * 4, 255 * 4 + 4))).toEqual([255, 0, 128, 255]);
  });
});
