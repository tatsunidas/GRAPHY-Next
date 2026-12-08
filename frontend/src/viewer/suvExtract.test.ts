/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** DICOM のデータセット（タグ番号の鍵）から読む経路。計算関数に値を直接渡すテストでは、タグの誤りが出ない。 */
import { describe, expect, it, vi } from "vitest";

const strings: Record<string, string> = {};
vi.mock("@cornerstonejs/core", () => ({ metaData: { get: () => undefined } }));
vi.mock("@cornerstonejs/dicom-image-loader", () => ({
  default: {
    wadouri: {
      parseImageId: () => ({ url: "u" }),
      dataSetCacheManager: {
        get: () => ({
          elements: {},
          string: (k: string) => strings[k],
          floatString: (k: string) => (strings[k] === undefined ? undefined : Number(strings[k])),
        }),
      },
    },
  },
}));

import { computeSuvScale, extractSuvParams } from "./suv";

function params(tags: Record<string, string>) {
  for (const k of Object.keys(strings)) delete strings[k];
  Object.assign(strings, {
    x00101030: "70", x00181074: "5000000", x00181075: "6586.2",
    x00080021: "20260101", x00080031: "100000", x00181072: "090000", ...tags,
  });
  return extractSuvParams("wadouri:x");
}

describe("extractSuvParams の Units (0054,1001)", () => {
  it("BQML は崩壊補正して換算する", () => {
    const p = params({ x00541001: "BQML" });
    expect(p.units).toBe("BQML");
    const r = computeSuvScale(p, "bw");
    expect("scale" in r && r.scale).toBeCloseTo(70000 / (5e6 * 2 ** (-3600 / 6586.2)), 6);
  });
  it("CNTS は装置の係数を使う。係数が無ければ適用しない", () => {
    expect(computeSuvScale(params({ x00541001: "CNTS", x70531000: "0.0005" }), "bw")).toMatchObject({ scale: 0.0005, unit: "SUVbw" });
    expect(computeSuvScale(params({ x00541001: "CNTS" }), "bw")).toEqual({ error: "philipsInvalid" });
  });
  it("GML はすでに SUV なので係数 1", () => {
    const p = params({ x00541001: "GML" });
    expect(p.alreadySuv).toBe(true);
    expect(computeSuvScale(p, "bw")).toMatchObject({ scale: 1 });
  });
  it("NONE は放射能濃度でないので適用しない", () => {
    for (const type of ["bw", "pid"] as const) expect(computeSuvScale(params({ x00541001: "NONE" }), type)).toEqual({ error: "notActivity" });
  });
});
