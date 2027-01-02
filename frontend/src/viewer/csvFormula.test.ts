/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 書き出した CSV を読み戻し、数式と読まれる文字列だけが変わることを確かめる。
import { describe, expect, it } from "vitest";
import { cell, neutralizeFormula, roiStatsToCsv } from "./roiStatsCsv";
import { roiPixelDumpToCsv } from "./roiPixelDump";
import { maskVoxelDumpCsvChunks } from "./maskVoxelDump";
import { valueCurveCsv } from "./pixelTimeCurve";
import { glamFeaturesCsv } from "../radiomics/GlamFeatureTable";
import { subjectsCsv } from "../radiomics/datasetCsv";
import { reportCsv } from "../inference/inferenceResults";

/** RFC 4180 の読み取り。 */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cur = "";
  let quoted = false;
  const src = text.replace(/^\uFEFF/, "").replace(/(\r?\n)+$/, "");
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(cur); cur = ""; }
    else if (c === "\n" || (c === "\r" && src[i + 1] === "\n")) {
      if (c === "\r") i++;
      row.push(cur); rows.push(row); row = []; cur = "";
    } else cur += c;
  }
  row.push(cur);
  rows.push(row);
  return rows;
}
const dataRow = (csv: string) => parseCsv(csv)[1];

describe("CSV の数式対策", () => {
  it("数式と読まれる文字で始まる文字列に ' を付け、数値は変えない", () => {
    for (const s of ["=1+1", "+cmd", "-1+1", "@SUM(A1)", "\t=1", "\r=1", "-125\\-130\\40", '=HYPERLINK("x","y")']) {
      expect(dataRow(`h\r\n${cell(s)}`), s).toEqual([`'${s}`]);
    }
    for (const s of ["-80", "+5", "-0.25", "-.5", "1.5e-3", "-2E+10", "-Infinity", "NaN", "100", "a=b", "", "ABC-1"]) {
      expect(neutralizeFormula(s), s).toBe(s);
    }
    expect(cell(-80)).toBe("-80");
    expect(cell(-1e-7)).toBe("-1e-7");
  });

  it("ROI の統計・画素値・マスクの画素値", () => {
    const stats = dataRow(roiStatsToCsv([{ index: 1, label: "=1+1", tool: "@t", stats: undefined }]));
    expect(stats.slice(0, 3)).toEqual(["1", "'=1+1", "'@t"]);

    const px = dataRow(roiPixelDumpToCsv([{ col: 0, row: 0, x: -80, value: -1000 }], { label: "=1+1", roiUid: "u", imageId: "id", unit: "HU" }));
    expect(px[0]).toBe("'=1+1");
    expect(px[4]).toBe("-80");
    expect(px[7]).toBe("-1000");

    const mask = maskVoxelDumpCsvChunks(
      [{ sliceIndex: 0, imageId: "id", width: 1, labels: [1], values: [-80] } as never],
      { label: "@SUM(A1)", maskId: "m", unit: "HU" },
    ).join("");
    expect(dataRow(mask)[0]).toBe("'@SUM(A1)");
    expect(dataRow(mask)).toContain("-80");
  });

  it("値の時系列・テクスチャの特徴量・被験者の対応表・推論の結果", () => {
    const curve = dataRow(valueCurveCsv([{ t: 0, value: -80, outOfPlaneMm: -1.5 }], "=u", ["a,b"]));
    expect(curve).toEqual(["0", "-80", "'=u", "-1.5", "a,b"]);

    const glam = parseCsv(glamFeaturesCsv({}, "=u", "=c"));
    expect(glam).toHaveLength(1);
    const name = "GLCM_mean";
    const withRow = parseCsv(glamFeaturesCsv(new Proxy({}, { has: () => true, get: () => -2 }) as Record<string, number>, "=u", "@c"));
    expect(withRow[1].slice(1), name).toEqual(["-2", "'=u", "'@c", ""]);

    const subjects = dataRow(subjectsCsv(new Map([["1.2", { code: "S001", patientId: "=1+1" }]]) as never, new Set(["1.2"])));
    expect(subjects).toEqual(["S001", "'=1+1", "1.2"]);

    const report = parseCsv(reportCsv(
      { values: [{ name: "-1+1", value: -3, unit: "mm" }], classes: [], texts: ["=A1"] } as never, "@model"));
    expect(report[1]).toEqual(["value", "'-1+1", "-3", "mm", "'@model"]);
    expect(report[2][2]).toBe("'=A1");
  });
});
