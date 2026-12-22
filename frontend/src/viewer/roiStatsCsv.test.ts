/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";
import { csvValueUnit, roiStatsCsvBlobText, roiStatsToCsv, type RoiStatsCsvRow } from "./roiStatsCsv";
import type { RoiStatsResult } from "./roiStats";

const stats = (over: Partial<RoiStatsResult> = {}): RoiStatsResult => ({
  roiUid: "u",
  tool: "RectangleROI",
  imageId: "wadouri:http://localhost:1/api/studies/1/instances/1.2.3/file",
  geometry: {
    kind: "area",
    areaMm2: 12.5,
    areaPx2: 50,
    perimeterMm: 14,
    perimeterPx: 28,
    longAxisMm: 5,
    shortAxisMm: 3,
    sampleCount: 138,
    spatiallyCalibrated: true,
  },
  values: {
    n: 138,
    mean: 43.2,
    sd: 11.8,
    min: 12,
    max: 88,
    median: 42,
    sum: 5961.6,
    p5: 20,
    p95: 70,
    skewness: 0.1,
    kurtosis: -0.2,
    entropy: 4.2,
    unit: "HU",
  },
  computedAt: 0,
  warnings: [],
  ...over,
});

const row = (over: Partial<RoiStatsCsvRow> = {}): RoiStatsCsvRow => ({
  index: 1,
  label: "肝S6",
  tool: "RectangleROI",
  stats: stats(),
  ...over,
});

const parse = (csv: string) => csv.split("\r\n").map((l) => l.split(","));

describe("csvValueUnit", () => {
  it("単一なら単位を返す", () => {
    expect(csvValueUnit([row()])).toBe("HU");
  });

  it("混在なら列名に埋め込まない（'mixed'）", () => {
    const suv = stats({ values: { ...stats().values!, unit: "SUVbw" } });
    expect(csvValueUnit([row(), row({ stats: suv })])).toBe("mixed");
  });

  it("統計が無ければ空", () => {
    expect(csvValueUnit([row({ stats: undefined })])).toBe("");
  });
});

describe("校正済みの単位（%ID/cc・SUVR）", () => {
  it("ヘッダの単位と単位列が一致する（校正の単位がそのまま出る）", () => {
    for (const unit of ["%ID/cc", "SUVR"]) {
      const r = row({ stats: stats({ values: { ...stats().values!, unit } }) });
      expect(csvValueUnit([r])).toBe(unit);
      const [header, data] = parse(roiStatsToCsv([r]));
      expect(header).toContain(`mean[${unit}]`);
      expect(data[header.indexOf("valueUnit")]).toBe(unit);
    }
  });
});

describe("roiStatsToCsv", () => {
  it("単位を列名に入れる（セルは数値のまま）", () => {
    const [header, data] = parse(roiStatsToCsv([row()]));
    expect(header).toContain("mean[HU]");
    expect(header).toContain("area[mm2]");
    expect(data[header.indexOf("mean[HU]")]).toBe("43.2"); // 単位は混ざらない
  });

  it("面積と使用画素数を別の列で出す（同じ量ではない）", () => {
    const [header, data] = parse(roiStatsToCsv([row()]));
    expect(data[header.indexOf("area[mm2]")]).toBe("12.5");
    expect(data[header.indexOf("samples")]).toBe("138");
  });

  it("出せない値は空セル（0 で埋めない）", () => {
    const open = stats({
      geometry: { kind: "line", perimeterMm: 38.6, perimeterPx: 77, sampleCount: 78, spatiallyCalibrated: true },
    });
    const [header, data] = parse(roiStatsToCsv([row({ stats: open })]));
    expect(data[header.indexOf("area[mm2]")]).toBe("");
    expect(data[header.indexOf("perimeter")]).toBe("38.6");
    expect(data[header.indexOf("lengthUnit")]).toBe("mm");
  });

  it("未校正では lengthUnit が px になる", () => {
    const uncal = stats({
      geometry: { kind: "area", areaPx2: 50, perimeterPx: 28, sampleCount: 138, spatiallyCalibrated: false },
    });
    const [header, data] = parse(roiStatsToCsv([row({ stats: uncal })]));
    expect(data[header.indexOf("lengthUnit")]).toBe("px");
    expect(data[header.indexOf("area[mm2]")]).toBe("");
    expect(data[header.indexOf("area[px2]")]).toBe("50");
  });

  it("統計が無い ROI も行としては出す（番号がずれない）", () => {
    const lines = parse(roiStatsToCsv([row(), row({ index: 2, stats: undefined })]));
    expect(lines.length).toBe(3);
    expect(lines[2][0]).toBe("2");
  });

  it("列は種別によらず固定（縦に並べたときに列がずれない）", () => {
    const open = stats({ geometry: { kind: "line", perimeterMm: 5, sampleCount: 10, spatiallyCalibrated: true } });
    const lines = parse(roiStatsToCsv([row(), row({ index: 2, stats: open })]));
    expect(lines[1].length).toBe(lines[0].length);
    expect(lines[2].length).toBe(lines[0].length);
  });

  it("カンマ・引用符・改行を含むラベルをエスケープする", () => {
    const csv = roiStatsToCsv([row({ label: 'a,b "c"\nd' })]);
    expect(csv).toContain('"a,b ""c""\nd"');
    // エスケープしたセル内の改行で行数が増えないこと（引用の中）。
    expect(csv.split("\r\n").length).toBe(2);
  });

  it("警告も列に出す（なぜ空なのかを CSV だけで追える）", () => {
    const bad = stats({ values: undefined, warnings: ["no-spacing", "no-pixels"] });
    const [header, data] = parse(roiStatsToCsv([row({ stats: bad })]));
    expect(data[header.indexOf("warnings")]).toBe("no-spacing no-pixels");
  });
});

describe("roiStatsCsvBlobText", () => {
  it("Excel 用に BOM を付ける", () => {
    expect(roiStatsCsvBlobText([row()]).charCodeAt(0)).toBe(0xfeff);
  });
});

describe("roiStatsToCsv（マスクの行）", () => {
  const mask = {
    maskId: "seg-1",
    voxels: 120,
    slices: 3,
    volumeMm3: 810,
    volumeMl: 0.81,
    voxelMm: [1.5, 1.5, 3] as [number, number, number],
    unit: "ms",
    imageId: "img",
    warnings: [],
    values: { n: 120, mean: 812.5, sd: 0, min: 812.5, max: 812.5, median: 812.5, sum: 97500, p5: 812.5, p95: 812.5, skewness: 0, kurtosis: 0, entropy: 0, unit: "ms" },
  };
  it("既存の列の位置は変えず、末尾に volume[mL] と slices を足す", () => {
    const [header, data] = parse(roiStatsToCsv([{ index: 1, label: "Cyl", tool: "mask", stats: undefined, mask }]));
    expect(header.slice(0, 3)).toEqual(["#", "label", "tool"]);
    // 点の位置の 6 列がその後ろに付く（既存の列の位置は変わらない）
    expect(header.indexOf("warnings")).toBe(header.length - 3 - 6);
    expect(header.slice(-8, -6)).toEqual(["volume[mL]", "slices"]);
    expect(data).toHaveLength(header.length);
    expect(data[header.indexOf("kind")]).toBe("volume");
    expect(data[header.indexOf("samples")]).toBe("120");
    expect(data[header.indexOf("mean[ms]")]).toBe("812.5");
    expect(data[header.indexOf("area[mm2]")]).toBe("");
    expect(data[header.indexOf("volume[mL]")]).toBe("0.81");
    expect(data[header.indexOf("slices")]).toBe("3");
  });
  it("2D の ROI の行は末尾 2 列が空で、列数が揃う", () => {
    const [header, data] = parse(roiStatsToCsv([row()]));
    expect(data).toHaveLength(header.length);
    expect(data.slice(-2)).toEqual(["", ""]);
  });
});

describe("Fusion（差分・乗算）の背景を測った行の記録", () => {
  const fusion = { backgroundSeriesUid: "S1", foregroundLabel: "PET, \"early\"", blend: "difference" as const };
  const row = (over: Partial<RoiStatsCsvRow> = {}): RoiStatsCsvRow => ({ index: 1, label: "L", tool: "RectangleROI", stats: stats(), ...over });

  it("負例: Fusion の行が無ければ列は増えない（既存の書き出しは変わらない）", () => {
    const head = roiStatsToCsv([row()]).split("\r\n")[0].split(",");
    expect(head).not.toContain("measuredOn");
    expect(head[head.length - 7]).toBe("slices"); // 点の位置の 6 列の手前まで従来どおり
  });

  it("正例: 1 行でも Fusion の背景なら末尾に 3 列。Fusion の行は値、そうでない行は空セル", () => {
    const lines = roiStatsToCsv([row({ fusion }), row({ index: 2 })]).split("\r\n");
    const head = lines[0].split(",");
    expect(head.slice(-9, -6)).toEqual(["measuredOn", "fusionBlend", "fusionForeground"]); // 点の位置の 6 列の手前
    expect(lines[1].includes(',background,difference,"PET, ""early""",')).toBe(true);
    expect(lines[2].endsWith(",".repeat(8))).toBe(true); // Fusion の 3 列＋点の位置の 6 列が空セル
    // 列数が全行そろう
    expect(lines[2].split(",").length).toBe(head.length);
  });
});

describe("点の位置の列（患者座標・画像面の位置）", () => {
  const point = (over: Partial<RoiStatsResult["geometry"]> = {}, top: Partial<RoiStatsResult> = {}): RoiStatsCsvRow => ({
    index: 2,
    label: "P1",
    tool: "GraphyPointROI",
    stats: stats({
      tool: "GraphyPointROI",
      geometry: { kind: "point", sampleCount: 1, spatiallyCalibrated: true, samplePx: [10, 4], positionLps: [-31.2, 14.8, 102.5], planePosMm: [5.25, 1.0625], ...over },
      ...top,
    }),
  });

  it("末尾に 6 列。点は値が入り、面・マスク・出せない値は空セル", () => {
    const [header, areaRow, ptRow] = parse(roiStatsToCsv([row(), point()]));
    const i = header.indexOf("lpsX[mm]");
    expect(header.slice(i)).toEqual(["lpsX[mm]", "lpsY[mm]", "lpsZ[mm]", "planeX[mm]", "planeY[mm]", "planeCalibration"]);
    expect(areaRow.slice(i)).toEqual(["", "", "", "", "", ""]);
    expect(areaRow.length).toBe(header.length);
    expect(ptRow.length).toBe(header.length);
    expect(ptRow.slice(i, i + 5)).toEqual(["-31.2", "14.8", "102.5", "5.25", "1.0625"]);
    expect(ptRow[i + 5]).toBe("");
  });

  it("XA: 患者座標は空、画像面の位置と校正の種別が入る", () => {
    const [header, , xa] = parse(roiStatsToCsv([row(), point({ positionLps: undefined }, { spatialCalibration: "Proj" })]));
    const i = header.indexOf("lpsX[mm]");
    expect(xa.slice(i, i + 3)).toEqual(["", "", ""]);
    expect(xa.slice(i + 3, i + 6)).toEqual(["5.25", "1.0625", "Proj"]);
  });

  it("画素間隔が無い点は画像面の位置が空（0 で埋めない）", () => {
    const [header, , p] = parse(roiStatsToCsv([row(), point({ planePosMm: undefined, spatiallyCalibrated: false })]));
    const i = header.indexOf("lpsX[mm]");
    expect(p.slice(i + 3, i + 6)).toEqual(["", "", ""]);
  });

  it("既存の列の位置は変わらない（新列はいつも最後）", () => {
    const [header] = parse(roiStatsToCsv([row()]));
    expect(header.slice(0, 5)).toEqual(["#", "label", "tool", "kind", "area[mm2]"]);
    expect(header.indexOf("slices")).toBe(header.indexOf("lpsX[mm]") - 1);
    const withFusion = parse(roiStatsToCsv([{ ...row(), fusion: { backgroundSeriesUid: "S1", foregroundLabel: "x", blend: "difference" as const } }]))[0];
    expect(withFusion.slice(-3 - 6, -6)).toEqual(["measuredOn", "fusionBlend", "fusionForeground"]);
  });

  it("マスク行も列数がそろう（空セル）", () => {
    const mask = {
      index: 3, label: "M", tool: "mask", stats: undefined,
      mask: { voxels: 10, values: undefined, imageId: "x", warnings: [], volumeMl: 1, slices: 2 },
    } as unknown as RoiStatsCsvRow;
    const [header, m] = parse(roiStatsToCsv([mask]));
    expect(m.length).toBe(header.length);
  });
});
