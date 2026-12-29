import { describe, expect, it } from "vitest";
import type { Series, Study } from "../api";
import { choosePriorSeries, dateKey, daysBetween, priorCandidates, type SeriesShape } from "./priorStudies";

const study = (uid: string, patientId: string, date: string | null, modality = "CT"): Study => ({
  studyInstanceUid: uid, patientId, patientName: "N", studyDate: date, studyDescription: null, modality, numberOfInstances: 1,
});
const now = study("now", "P1", "20261220");

describe("priorCandidates", () => {
  it("同じ患者 ID で日付が前の同じモダリティを、新しい順に出す", () => {
    const got = priorCandidates([study("a", "P1", "20250101"), study("b", "P1", "20260615"), now], now, "CT");
    expect(got.map((s) => s.studyInstanceUid)).toEqual(["b", "a"]);
  });
  it("患者 ID が一部だけ同じ・別の大文字小文字・同じ日・後の日・別のモダリティ・日付なしは出さない", () => {
    const list = [
      study("part", "P10", "20260101"), study("prefix", "P", "20260101"), study("case", "p1", "20260101"),
      study("same", "P1", "20261220"), study("later", "P1", "20270101"), study("mr", "P1", "20260101", "MR"),
      study("nodate", "P1", null),
    ];
    expect(priorCandidates(list, now, "CT")).toEqual([]);
  });
  it("患者 ID が空の検査は対象外", () => {
    const cur = study("now", "", "20261220");
    expect(priorCandidates([study("a", "", "20250101")], cur, "CT")).toEqual([]);
  });
  it("日付の読み取りと日数", () => {
    expect(dateKey("2026-06-15")).toBe("20260615");
    expect(dateKey("x")).toBeNull();
    expect(daysBetween("20260615", "20261220")).toBe(188);
  });
});

const shape = (uid: string, o: Partial<SeriesShape> & { desc?: string; modality?: string; number?: number } = {}): SeriesShape => ({
  series: {
    seriesInstanceUid: uid, modality: o.modality ?? "CT", seriesNumber: o.number ?? 1,
    seriesDescription: o.desc ?? null, sopClassUid: null, numberOfInstances: 1,
  } as Series,
  normal: o.normal === undefined ? [0, 0, 1] : o.normal,
  spacingMm: o.spacingMm === undefined ? 5 : o.spacingMm,
  slices: o.slices ?? 40,
});

describe("choosePriorSeries", () => {
  const cur = shape("cur", { desc: "Chest axial" });
  it("説明が同じものを先に、次に間隔の近いもの", () => {
    const list = [shape("thin", { spacingMm: 1 }), shape("same", { desc: "CHEST  AXIAL", spacingMm: 2 }), shape("near")];
    expect(choosePriorSeries(cur, list)?.series.seriesInstanceUid).toBe("same");
    expect(choosePriorSeries(cur, [list[0], list[2]])?.series.seriesInstanceUid).toBe("near");
  });
  it("向きが違う・1 枚だけ・別のモダリティ・幾何なしは選ばない", () => {
    const list = [
      shape("sag", { normal: [1, 0, 0] }), shape("one", { slices: 1 }), shape("mr", { modality: "MR" }), shape("flat", { normal: null }),
    ];
    expect(choosePriorSeries(cur, list)).toBeNull();
  });
});
