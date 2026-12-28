/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";
import { doseColor, doseRgba, sampleDoseOnSlice } from "./doseOverlay";
import { makeVolume } from "./regGeometry";

/** 線量 = x（mm）。画素の中心が 0,2,4 mm。 */
const dose = makeVolume(Float32Array.from([0, 2, 4, 0, 2, 4, 0, 2, 4, 0, 2, 4]), [3, 2, 2], [1, 0, 0, 0, 1, 0], [0, 0, 0], 2, 2, [0, 0, 2]);

describe("sampleDoseOnSlice", () => {
  it("reads the dose at each background pixel centre, NaN outside the grid", () => {
    const got = sampleDoseOnSlice(dose, { iop: [1, 0, 0, 0, 1, 0], ipp: [-1, 0, 1], pixelSpacingCol: 1.5, pixelSpacingRow: 3, cols: 5, rows: 2 });
    expect([...got].map((v) => (Number.isNaN(v) ? null : Math.round(v * 10) / 10))).toEqual([null, 0.5, 2, 3.5, null, null, null, null, null, null]);
  });
});

describe("doseRgba", () => {
  it("leaves the outside and below the cutoff transparent", () => {
    const rgba = doseRgba([NaN, 0, 5.9, 6, 60], 60, 10);
    expect([3, 7, 11, 15, 19].map((i) => rgba[i])).toEqual([0, 0, 0, 255, 255]);
    expect([...rgba.slice(16, 19)]).toEqual(doseColor(1));
  });

  it("goes from blue to red", () => {
    expect(doseColor(0.25)[2]).toBe(255);
    expect(doseColor(0.75)[0]).toBe(255);
    expect(doseColor(0.75)[2]).toBe(0);
  });

  it("paints nothing without a positive reference", () => {
    expect(doseRgba([1, 2], 0, 10).some((v) => v)).toBe(false);
  });
});
