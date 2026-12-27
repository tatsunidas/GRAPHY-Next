// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { ReportDetail } from "../api";

vi.mock("@cornerstonejs/core", () => ({ imageLoader: {}, utilities: {} }));
vi.mock("../viewer/cornerstoneSetup", () => ({ ensureCornerstoneInitialized: async () => {} }));

import { collectPrintKeyImages, grayscaleRgba, keyCanvasSize } from "./printKeyImages";
import { DEFAULT_PRINT_SETUP, loadPrintSetup, savePrintSetup } from "./printSetupStore";

const key = (sop: string, sortOrder: number, frameNumber: number | null = null) => ({ id: sop, sopInstanceUid: sop, seriesInstanceUid: "se", frameNumber, label: sop, annotation: null, sortOrder });
const report = (status: "DRAFT" | "FINAL", updatedAt: string, keyImages: ReturnType<typeof key>[], studyInstanceUid = "S1") =>
  ({ status, updatedAt, studyInstanceUid, keyImages }) as unknown as ReportDetail;
const ids = (list: { sopInstanceUid: string; frameNumber: number | null }[]) => list.map((k) => `${k.sopInstanceUid}${k.frameNumber ? `#${k.frameNumber}` : ""}`);

describe("collectPrintKeyImages", () => {
  it("下書きが先、続いて新しい順の確定済み。同じ画像は 1 回", () => {
    const got = collectPrintKeyImages("S1", [
      report("FINAL", "2026-01-01T00:00:00Z", [key("old", 0)]),
      report("FINAL", "2026-02-01T00:00:00Z", [key("b", 1), key("a", 0)]),
      report("DRAFT", "2025-01-01T00:00:00Z", [key("d2", 1), key("a", 0)]),
    ]);
    expect(ids(got)).toEqual(["a", "d2", "b", "old"]);
  });

  it("同じ SOP でもフレームが違えば別の画像", () => {
    const got = collectPrintKeyImages("S1", [report("DRAFT", "x", [key("m", 0, 5), key("m", 1), key("m", 2, 1), key("m", 3, 5)])]);
    expect(ids(got)).toEqual(["m#5", "m", "m#1"]);
  });

  it("別の検査のレポートは入れない。確定済みだけ・登録なしも扱える", () => {
    expect(ids(collectPrintKeyImages("S1", [report("DRAFT", "x", [key("other", 0)], "S2"), report("FINAL", "y", [key("a", 0)])]))).toEqual(["a"]);
    expect(collectPrintKeyImages("S1", [report("DRAFT", "x", [])])).toEqual([]);
  });
});

describe("grayscaleRgba", () => {
  const gray = (px: ArrayLike<number>, a: Partial<Parameters<typeof grayscaleRgba>[2]> = {}) => {
    const out = grayscaleRgba(px, px.length, { scale: 1, offset: 0, center: 10000, width: 20000, ...a });
    return Array.from({ length: px.length }, (_, i) => out[i * 4]);
  };

  it("小数の値もそのまま窓に当てる（Bq/mL の PET）。範囲外は切り詰め、不透明", () => {
    expect(gray(new Float32Array([-5, 0, 207.5, 10000, 20000, 99999]))).toEqual([0, 0, 3, 128, 255, 255]);
    expect(grayscaleRgba([1], 1, { scale: 1, offset: 0, center: 0, width: 1 })[3]).toBe(255);
  });

  it("換算前の値には係数を当てる。反転・SIGMOID・幅 0 も扱う", () => {
    expect(gray([1064], { offset: -1024, center: 40, width: 400 })).toEqual([128]);
    expect(gray([0, 20000], { invert: true })).toEqual([255, 0]);
    expect(gray([0, 10000, 20000], { sigmoid: true })).toEqual([30, 128, 225]);
    expect(gray([9, 11], { center: 10, width: 0 })).toEqual([0, 255]);
  });
});

describe("keyCanvasSize", () => {
  it("元の行列。画素が正方形でないときは、減らさない側に伸ばす", () => {
    expect(keyCanvasSize(640, 480)).toEqual([640, 480]);
    expect(keyCanvasSize(640, 480, 0.5, 0.5)).toEqual([640, 480]);
    expect(keyCanvasSize(100, 100, 2, 1)).toEqual([100, 200]);
    expect(keyCanvasSize(100, 100, 1, 2)).toEqual([200, 100]);
  });
});

describe("割り付けの記憶", () => {
  it("対象ごとに覚え、範囲外は既定に戻す", () => {
    localStorage.clear();
    expect(loadPrintSetup("key")).toMatchObject({ rows: 2, cols: 2 });
    savePrintSetup("key", { ...DEFAULT_PRINT_SETUP, rows: 3, cols: 4 });
    expect(loadPrintSetup("key")).toMatchObject({ rows: 3, cols: 4 });
    savePrintSetup("key", { ...DEFAULT_PRINT_SETUP, rows: 7, cols: 0 });
    expect(loadPrintSetup("key")).toMatchObject({ rows: 2, cols: 2 });
  });
});

describe("grayscaleRgba: VOI LUT", () => {
  it("表の値で描く（値は校正値に直してから引く）", () => {
    const lut = { firstValueMapped: -1, bitsPerEntry: 8, values: Uint16Array.from([0, 100, 255]) };
    const rgba = grayscaleRgba([1023, 1024, 1025, 2000], 4, { scale: 1, offset: -1024, center: 0, width: 1, lut });
    expect([rgba[0], rgba[4], rgba[8], rgba[12]]).toEqual([0, 100, 255, 255]);
  });
});

