import { describe, expect, it } from "vitest";

import { roiStatsToCsv } from "./roiStatsCsv";
import { computeRoiStatsFrom } from "./roiStats";
import { roiStatsTextLines } from "./roiStatsText";

const t = (k: string) => k;

/** 30 × 20 mm の長方形（画素間隔 0.5 × 1.0 mm → 60 × 20 画素）。 */
function rect(extra: Partial<Parameters<typeof computeRoiStatsFrom>[0]> = {}) {
  return computeRoiStatsFrom({
    roiUid: "r",
    imageId: "i",
    tool: "PlanarFreehandROI",
    pointsPx: [[10, 10], [70, 10], [70, 30], [10, 30]],
    closed: true,
    slice: null,
    spacingX: 0.5,
    spacingY: 1,
    unit: "",
    ...extra,
  });
}

describe("閉じた輪郭の径", () => {
  it("最小幅・面積から・周囲長から（非等方の画素でも mm で同じ）", () => {
    const g = rect().geometry;
    expect(g.minWidthMm).toBeCloseTo(20, 9);
    expect(g.areaDiameterMm).toBeCloseTo(2 * Math.sqrt(600 / Math.PI), 9);
    expect(g.perimeterDiameterMm).toBeCloseTo(100 / Math.PI, 9);
  });

  it("画面の行と CSV の末尾の列に出る", () => {
    const r = rect();
    const text = roiStatsTextLines(r, "full", t).join("\n");
    expect(text).toContain("roiStats.minWidth: 20");
    const [head, row] = roiStatsToCsv([{ index: 1, label: "a", tool: r.tool, stats: r }]).split("\r\n");
    expect(head.endsWith("minWidth[mm],areaDiameter[mm],perimeterDiameter[mm]")).toBe(true);
    const cells = row.split(",");
    expect(Number(cells[cells.length - 3])).toBeCloseTo(20, 9);
  });

  it("負例: 画素間隔が無い・開いた曲線では出さず、CSV の列も増えない", () => {
    for (const r of [rect({ spacingX: null, spacingY: null }), rect({ closed: false })]) {
      expect(r.geometry.minWidthMm).toBeUndefined();
      expect(r.geometry.areaDiameterMm).toBeUndefined();
      expect(roiStatsToCsv([{ index: 1, label: "a", tool: r.tool, stats: r }])).not.toContain("minWidth");
    }
  });
});
