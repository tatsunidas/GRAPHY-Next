/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";
import {
  formatArea,
  formatLength,
  formatMeanSd,
  formatPixelCoord,
  formatLps,
  formatPlanePos,
  formatNumber,
  formatValue,
  roiStatsSummary,
  roiStatsTextLines,
  valueUnitLabel,
} from "./roiStatsText";
import type { RoiStatsResult, RoiValueStats } from "./roiStats";

/** テストでは辞書に依存せず、キーをそのまま返す `t`（整形の検査に集中する）。 */
const t = (key: string) => (key === "roiStats.unit.raw" ? "(raw)" : key.replace("roiStats.", ""));

const values = (over: Partial<RoiValueStats> = {}): RoiValueStats => ({
  n: 138,
  mean: 43.21,
  sd: 11.83,
  min: 12,
  max: 88,
  median: 42,
  sum: 5963,
  p5: 20,
  p95: 70,
  skewness: 0.1,
  kurtosis: -0.2,
  entropy: 4.2,
  unit: "HU",
  ...over,
});

const result = (over: Partial<RoiStatsResult> = {}): RoiStatsResult => ({
  roiUid: "u",
  tool: "RectangleROI",
  imageId: "wadouri:x",
  geometry: {
    kind: "area",
    areaMm2: 12.44,
    areaPx2: 49.76,
    perimeterMm: 14.2,
    perimeterPx: 28.4,
    longAxisMm: 5.12,
    shortAxisMm: 3.04,
    sampleCount: 138,
    spatiallyCalibrated: true,
  },
  values: values(),
  computedAt: 0,
  warnings: [],
  ...over,
});

describe("formatNumber", () => {
  it("桁に応じて短くする", () => {
    expect(formatNumber(1234.5)).toBe("1235");
    expect(formatNumber(43.21)).toBe("43.21");
    expect(formatNumber(43.2)).toBe("43.2");
    expect(formatNumber(43)).toBe("43");
    expect(formatNumber(0)).toBe("0");
  });

  it("1 未満は有効数字で残す（SUV を 0 に潰さない）", () => {
    // 0.0421 を小数 2 桁に丸めると 0.04 になり、SUV の議論ができなくなる。
    expect(formatNumber(0.0421)).toBe("0.0421");
    expect(formatNumber(0.5)).toBe("0.5");
  });

  it("非有限値はダッシュ", () => {
    expect(formatNumber(NaN)).toBe("—");
    expect(formatNumber(Infinity)).toBe("—");
  });
});

describe("単位の扱い", () => {
  it("raw は「未校正」と分かる表記にする（数字だけ出さない）", () => {
    expect(valueUnitLabel("raw", t)).toBe("(raw)");
    expect(formatValue(12.5, "raw", t)).toBe("12.5 (raw)");
  });

  it("単位不明（空文字）は何も付けない", () => {
    expect(formatValue(12.5, "", t)).toBe("12.5");
  });

  it("SUV はそのまま出る", () => {
    expect(formatMeanSd(values({ mean: 4.2, sd: 1.1, unit: "SUVbw" }), t)).toBe("4.2 ± 1.1 SUVbw");
  });
});

describe("面積・長さ", () => {
  it("mm があれば mm、無ければ px と明示する（mm を捏造しない）", () => {
    expect(formatArea(result())).toBe("12.44 mm²");
    const uncal = result({
      geometry: { kind: "area", areaPx2: 49.76, perimeterPx: 28.4, sampleCount: 138, spatiallyCalibrated: false },
    });
    expect(formatArea(uncal)).toBe("49.76 px²");
    expect(formatLength(uncal)).toBe("28.4 px");
  });

  it("面積が無ければ null", () => {
    expect(
      formatArea(result({ geometry: { kind: "line", perimeterMm: 10, sampleCount: 20, spatiallyCalibrated: true } })),
    ).toBeNull();
  });
});

describe("roiStatsTextLines", () => {
  it("compact は 2 行（面積と平均±SD）", () => {
    const lines = roiStatsTextLines(result(), "compact", t);
    expect(lines).toEqual(["area: 12.44 mm²", "mean: 43.21 ± 11.83 HU"]);
  });

  it("full は最小・最大・中央値・画素数・周囲長・長径×短径も出す", () => {
    const lines = roiStatsTextLines(result(), "full", t);
    expect(lines[0]).toBe("area: 12.44 mm²");
    expect(lines).toContain("min: 12 HU");
    expect(lines).toContain("max: 88 HU");
    expect(lines).toContain("median: 42 HU");
    expect(lines).toContain("n: 138");
    expect(lines).toContain("perimeter: 14.2 mm");
    expect(lines).toContain("axes: 5.12 mm × 3.04 mm");
  });

  it("開いた ROI は長さ＋画素統計（面積は出さない）", () => {
    const open = result({
      tool: "GraphyPolylineROI",
      geometry: { kind: "line", perimeterMm: 38.6, perimeterPx: 77.2, sampleCount: 78, spatiallyCalibrated: true },
    });
    const lines = roiStatsTextLines(open, "compact", t);
    expect(lines).toEqual(["length: 38.6 mm", "mean: 43.21 ± 11.83 HU"]);
  });

  it("プローブは読んだ画素の座標＋値", () => {
    const point = result({
      tool: "Probe",
      geometry: { kind: "point", samplePx: [256, 118], sampleCount: 1, spatiallyCalibrated: true },
      values: values({ n: 1, mean: -102, sd: 0 }),
    });
    expect(roiStatsTextLines(point, "compact", t)).toEqual(["coord: (256, 118)", "-102 HU"]);
    // full でも同じ（プローブは元々行数が少ないので詳細で増やす項目が無い）。
    expect(roiStatsTextLines(point, "full", t)).toEqual(["coord: (256, 118)", "-102 HU"]);
  });

  it("プローブでも samplePx が無ければ座標行を出さない（'—' を並べない）", () => {
    const point = result({
      tool: "Probe",
      geometry: { kind: "point", sampleCount: 1, spatiallyCalibrated: true },
      values: values({ n: 1, mean: -102, sd: 0 }),
    });
    expect(roiStatsTextLines(point, "compact", t)).toEqual(["-102 HU"]);
  });

  it("統計がまだ無ければ幾何だけ出す（'—' を並べない）", () => {
    const geomOnly = result({ values: undefined });
    expect(roiStatsTextLines(geomOnly, "compact", t)).toEqual(["area: 12.44 mm²"]);
  });

  it("計測できないツール・未計算では空（既存ラベルを消す判断はここでしない）", () => {
    expect(roiStatsTextLines(undefined, "full", t)).toEqual([]);
    const none = result({ geometry: { kind: "none", sampleCount: 0, spatiallyCalibrated: true }, values: undefined });
    expect(roiStatsTextLines(none, "full", t)).toEqual([]);
  });
});

describe("roiStatsSummary", () => {
  it("隅一覧の 1 行", () => {
    expect(roiStatsSummary(result(), t)).toBe("12.44 mm²  43.21 ± 11.83 HU");
  });

  it("プローブは座標と値", () => {
    const point = result({
      tool: "Probe",
      geometry: { kind: "point", samplePx: [10, 20], sampleCount: 1, spatiallyCalibrated: true },
      values: values({ n: 1, mean: -102, sd: 0 }),
    });
    expect(roiStatsSummary(point, t)).toBe("(10, 20)  -102 HU");
  });

  it("統計が無ければサイズだけ", () => {
    expect(roiStatsSummary(result({ values: undefined }), t)).toBe("12.44 mm²");
  });

  it("未計算・対象外は空", () => {
    expect(roiStatsSummary(undefined, t)).toBe("");
  });
});

describe("formatPixelCoord", () => {
  it("samplePx をそのまま (col, row) で出す", () => {
    expect(formatPixelCoord({ kind: "point", samplePx: [0, 0], sampleCount: 1, spatiallyCalibrated: true })).toBe("(0, 0)");
  });

  it("samplePx が無ければ null（centroidPx を丸めて代用しない）", () => {
    expect(formatPixelCoord({ kind: "point", centroidPx: [3.7, 8.2], sampleCount: 1, spatiallyCalibrated: true })).toBeNull();
  });
});

describe("roiStatsTextLines: ROI 名（名前のみ・名前を表示）", () => {
  it("名前のみ: 名前の 1 行だけで、数値の行は 0（正例）", () => {
    expect(roiStatsTextLines(result(), "nameOnly", t, "肝右葉")).toEqual(["肝右葉"]);
  });

  it("名前のみ: 名前が空・空白だけなら枠を出さない（負例。空行や undefined を作らない）", () => {
    expect(roiStatsTextLines(result(), "nameOnly", t, "")).toEqual([]);
    expect(roiStatsTextLines(result(), "nameOnly", t, "   ")).toEqual([]);
    expect(roiStatsTextLines(result(), "nameOnly", t, undefined)).toEqual([]);
  });

  it("名前のみ: 統計がまだ無くても名前は出る（数値を待たない）", () => {
    expect(roiStatsTextLines(undefined, "nameOnly", t, "肝")).toEqual(["肝"]);
  });

  it("要約・詳細: 名前があれば先頭に足し、残りは名前無しと同じ", () => {
    for (const d of ["compact", "full"] as const) {
      const base = roiStatsTextLines(result(), d, t);
      expect(roiStatsTextLines(result(), d, t, "肝")).toEqual(["肝", ...base]);
    }
  });

  it("要約・詳細: 名前が空なら現状と同一（回帰）", () => {
    for (const d of ["compact", "full"] as const) {
      const base = roiStatsTextLines(result(), d, t);
      expect(roiStatsTextLines(result(), d, t, "")).toEqual(base);
      expect(roiStatsTextLines(result(), d, t, "  ")).toEqual(base);
    }
  });
});

describe("点の位置の整形", () => {
  const pointResult = (g: object, cal?: string) =>
    ({
      roiUid: "p",
      tool: "GraphyPointROI",
      imageId: "x",
      spatialCalibration: cal,
      geometry: { kind: "point", sampleCount: 1, spatiallyCalibrated: true, ...g },
      values: { n: 1, mean: 41, sd: 0, min: 41, max: 41, median: 41, sum: 41, p5: 41, p95: 41, skewness: 0, kurtosis: 0, entropy: 0, unit: "HU" },
      computedAt: 0,
      warnings: [],
    }) as unknown as Parameters<typeof formatPlanePos>[0];

  it("formatLps: 3 成分の mm。無ければ null", () => {
    expect(formatLps(pointResult({ positionLps: [-31.2, 14.8, 102.5] }).geometry)).toBe("(-31.2, 14.8, 102.5) mm");
    expect(formatLps(pointResult({}).geometry)).toBeNull();
    expect(formatLps(pointResult({ positionLps: [NaN, 1, 2] }).geometry)).toBeNull();
  });

  it("formatPlanePos: (x, y) mm ＋ 校正の種別（長さと同じ規則）。無ければ null", () => {
    expect(formatPlanePos(pointResult({ planePosMm: [5.25, 1.06] }))).toBe("(5.25, 1.06) mm");
    expect(formatPlanePos(pointResult({ planePosMm: [5.25, 1.06] }, "Proj"))).toBe("(5.25, 1.06) mm Proj");
    expect(formatPlanePos(pointResult({}))).toBeNull();
  });

  it("詳細（full）にだけ患者座標と画像面の位置の行が出る（要約 compact は従来のまま）", () => {
    const r = pointResult({ samplePx: [10, 4], positionLps: [1, 2, 3], planePosMm: [4, 5] });
    const tt = (k: string) => k;
    const compact = roiStatsTextLines(r, "compact", tt);
    const full = roiStatsTextLines(r, "full", tt);
    expect(compact.some((l) => l.startsWith("roiStats.lps"))).toBe(false);
    expect(full).toContain("roiStats.lps: (1, 2, 3) mm");
    expect(full).toContain("roiStats.planePos: (4, 5) mm");
  });
});
