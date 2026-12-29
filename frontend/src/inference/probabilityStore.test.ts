/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { afterEach, describe, expect, it } from "vitest";
import {
  closeProbability, countAtLeast, getProbability, heatSliceRgba, openProbability, setProbability, thresholdMask,
  type ProbabilityResult,
} from "./probabilityStore";

const result = (initial?: number): ProbabilityResult => ({
  seriesUid: "1.2", grid: { dims: [2, 2, 1], spacing: [1, 1, 1], ipp: [0, 0, 0], iop: [1, 0, 0, 0, 1, 0], sliceStep: [0, 0, 1] },
  data: new Float32Array([0, 0.3, 0.5, 0.9]), model: "m", version: "1", initial,
});

afterEach(closeProbability);

describe("確率のしきい値", () => {
  it("初期値はプラグインの指定、無ければ・範囲外なら 0.50", () => {
    openProbability(result(0.7));
    expect(getProbability()?.threshold).toBe(0.7);
    openProbability(result());
    expect(getProbability()?.threshold).toBe(0.5);
    openProbability(result(3));
    expect([getProbability()?.threshold, getProbability()?.initial]).toEqual([0.5, undefined]);
  });
  it("しきい値以上を塗る。範囲外の値は受けない", () => {
    openProbability(result());
    const data = getProbability()!.data;
    expect([...thresholdMask(data, 0.5)]).toEqual([0, 0, 1, 1]);
    expect(countAtLeast(data, 0.2)).toBe(3);
    setProbability({ threshold: Number.NaN });
    setProbability({ threshold: 1.5 });
    expect(getProbability()?.threshold).toBe(0.5);
  });
  it("色の表示は、低い確率を描かない", () => {
    const rgba = heatSliceRgba(new Float32Array([0, 1, Number.NaN, 0.5]), 0, 2, 2);
    expect([rgba[3], rgba[11]]).toEqual([0, 0]);
    expect(rgba[4]).toBeGreaterThan(rgba[6]); // 1.0 は赤
    expect(rgba[15]).toBeGreaterThan(0);
  });
});
