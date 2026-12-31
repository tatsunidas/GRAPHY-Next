import { describe, expect, it } from "vitest";
import { computeRoiStatsFrom } from "./roiStats";
import { accumulateMaskStats, collectMaskValues } from "./maskStatsCore";
import { formatPadding, roiStatsTextLines } from "./roiStatsText";
import { PADDING_CSV_HEADER, SHAPE_CSV_HEADER, roiStatsToCsv } from "./roiStatsCsv";

const t = ((key: string, p?: Record<string, unknown>) => (p ? `${key}:${p.n}` : key)) as never;
// 4×1 の画像。左の 2 画素が余白（-2000）。
const slice = { values: Float32Array.from([-2000, -2000, 10, 30]), width: 4, height: 1 };
const padding = { lo: -2000, hi: -2000 };
const roi = (over: object = {}) =>
  computeRoiStatsFrom({
    roiUid: "r",
    tool: "RectangleROI",
    imageId: "i",
    pointsPx: [[0, 0], [4, 0], [4, 1], [0, 1]],
    slice,
    unit: "HU",
    spacingX: 1,
    spacingY: 1,
    ...over,
  });

describe("ROI の統計と余白", () => {
  it("既定は値を変えず、含んでいる画素数を添える", () => {
    const before = roi();
    const r = roi({ padding });
    expect(r.values).toEqual(before.values);
    expect(r.padding).toEqual({ count: 2, excluded: false });
    expect(before.padding).toBeUndefined();
    expect(roiStatsTextLines(r, "compact", t)).toContain("roiStats.padding.included:2");
  });
  it("除く設定では母集団から外す（除いた数＋残った数＝総数）", () => {
    const r = roi({ padding, excludePadding: true, withHistogram: true });
    expect(r.values).toMatchObject({ n: 2, mean: 20, min: 10, max: 30 });
    expect(r.padding!.count + r.values!.n).toBe(r.geometry.sampleCount);
    expect(r.histogram!.counts.reduce((a, b) => a + b, 0)).toBe(2);
    expect(roiStatsTextLines(r, "full", t)).toContain("roiStats.padding.excluded:2");
  });
  it("全部が余白なら値を出さず理由を返す", () => {
    const r = roi({ padding: { lo: -3000, hi: 100 }, excludePadding: true });
    expect(r.values).toBeUndefined();
    expect(r.warnings).toContain("all-padding");
    expect(r.warnings).not.toContain("no-pixels");
  });
  it("CSV は、余白がある書き出しにだけ末尾の 2 列を足す", () => {
    const plain = roiStatsToCsv([{ index: 1, label: "a", tool: "RectangleROI", stats: roi() }]).split("\r\n");
    const withPadding = roiStatsToCsv([
      { index: 1, label: "a", tool: "RectangleROI", stats: roi({ padding }) },
      { index: 2, label: "b", tool: "RectangleROI", stats: roi() },
    ]).split("\r\n");
    // 面の径の 3 列は、余白の列よりも後ろ（既存の列の位置を変えない）。
    const shape = `,${SHAPE_CSV_HEADER.join(",")}`;
    expect(plain[0].endsWith(shape)).toBe(true);
    expect(withPadding[0]).toBe(`${plain[0].slice(0, -shape.length)},${PADDING_CSV_HEADER.join(",")}${shape}`);
    const withoutShape = (row: string) => row.split(",").slice(0, -SHAPE_CSV_HEADER.length).join(",");
    expect(withoutShape(withPadding[1]).endsWith(",2,false")).toBe(true);
    expect(withoutShape(withPadding[2]).endsWith(",,")).toBe(true);
  });
  it("余白が無ければ文は無い", () => {
    expect(formatPadding(undefined, undefined, t)).toBeNull();
    expect(formatPadding(0, false, t)).toBeNull();
  });
});

describe("マスクの統計と余白・非有限値", () => {
  const slices = [{ labels: [1, 1, 1, 1], values: [-2000, -2000, 10, 30], padding }];
  it("既定は値を変えず数だけ返す", () => {
    const a = accumulateMaskStats(slices);
    expect(a).toMatchObject({ voxels: 4, valuedVoxels: 4, mean: -990, min: -2000, paddingVoxels: 2, paddingExcluded: false });
    const c = collectMaskValues(slices);
    expect([...c.values]).toEqual([-2000, -2000, 10, 30]);
    expect(c).toMatchObject({ paddingVoxels: 2, paddingExcluded: false });
  });
  it("除く設定では値の母集団から外す（体積の画素数は変えない）", () => {
    const a = accumulateMaskStats(slices, undefined, true);
    expect(a).toMatchObject({ voxels: 4, valuedVoxels: 2, mean: 20, min: 10, max: 30, paddingVoxels: 2, paddingExcluded: true });
    expect(a.valuedVoxels + a.paddingVoxels!).toBe(a.voxels);
    const c = collectMaskValues(slices, undefined, true);
    expect([...c.values].filter(Number.isFinite)).toEqual([10, 30]);
    expect(c.voxels).toBe(4);
  });
  it("非有限値は平均に混ぜない", () => {
    expect(accumulateMaskStats([{ labels: [1, 1, 1], values: [NaN, 2, 4] }])).toMatchObject({ voxels: 3, valuedVoxels: 2, mean: 3 });
  });
  it("余白の宣言が無ければ項目を足さない", () => {
    expect(accumulateMaskStats([{ labels: [1], values: [5] }])).not.toHaveProperty("paddingVoxels");
  });
});
