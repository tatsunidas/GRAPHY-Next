/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";

import { buildProtocol, pickDraftSeries, previewSlots, suggestSlots, type DraftForm } from "./hangingDraft";
import { planHanging } from "./hangingApply";

const s = (uid: string, n: number | null, desc: string | null, modality = "MR") => ({
  seriesInstanceUid: uid, seriesNumber: n, seriesDescription: desc, modality, sopClassUid: "1.2.840.10008.5.1.4.1.1.4",
});
const study = { modality: "MR", studyDescription: "brain" };

const form = (slots: DraftForm["slots"], extra: Partial<DraftForm> = {}): DraftForm => ({
  name: "頭部", modality: "MR", studyText: null, slots, grid: { rows: 1, cols: 2 }, gridPortrait: null, ...extra,
});

/** 下書き → 解析 → 適用で並ぶ UID。 */
const applied = (wanted: ReturnType<typeof s>[], all: ReturnType<typeof s>[]) => {
  const built = buildProtocol("p-x", form(suggestSlots(wanted, all)));
  if (!built.ok) throw new Error(built.errors.join());
  const plan = planHanging(built.protocol, study, all, { portrait: false });
  if (!plan.ok) throw new Error(plan.reason);
  return plan.series.map((x) => x.seriesInstanceUid);
};

describe("suggestSlots", () => {
  it("説明で区別できるときは説明を使う", () => {
    const all = [s("a", 1, "T1"), s("b", 2, "T2")];
    expect(suggestSlots([all[1], all[0]], all).map((x) => x.by)).toEqual(["description", "description"]);
    expect(applied([all[1], all[0]], all)).toEqual(["b", "a"]);
  });
  it("説明が部分一致で別のシリーズに当たるときは番号にする", () => {
    const all = [s("post", 1, "T1 post"), s("pre", 2, "T1")];
    expect(suggestSlots([all[1]], all).map((x) => x.by)).toEqual(["number"]);
    expect(applied([all[1]], all)).toEqual(["pre"]);
  });
  it("同じ説明が 2 本でも往復する（番号の小さい方から取る順なら説明のまま）", () => {
    const all = [s("a", 1, "DWI"), s("b", 2, "DWI")];
    expect(suggestSlots(all, all).map((x) => x.by)).toEqual(["description", "description"]);
    expect(suggestSlots([all[1], all[0]], all).map((x) => x.by)).toEqual(["number", "description"]);
    expect(applied([all[1], all[0]], all)).toEqual(["b", "a"]);
  });
  it("説明も番号も無ければモダリティ", () => {
    const all = [s("a", null, null, "CT")];
    expect(suggestSlots(all, all).map((x) => x.by)).toEqual(["modality"]);
  });
  it("長い説明は上限で切っても当たる", () => {
    const all = [s("a", 1, "x".repeat(150))];
    expect(applied(all, all)).toEqual(["a"]);
  });
});

describe("previewSlots", () => {
  it("書きかけの規則と、合わない規則は null。ほかの行はそのまま", () => {
    const all = [s("a", 1, "T1"), s("b", 2, "T2")];
    const slots = suggestSlots(all, all);
    expect(previewSlots([{ ...slots[0], description: "" }, slots[1]], all).map((x) => x?.seriesInstanceUid ?? null)).toEqual([null, "b"]);
    expect(previewSlots([{ ...slots[0], by: "number", number: "9" }, slots[1]], all).map((x) => x?.seriesInstanceUid ?? null)).toEqual([null, "b"]);
  });
});

describe("pickDraftSeries", () => {
  it("別の検査・連結/一時・同じシリーズの 2 枚目を外し、理由ごとに数える", () => {
    const a = s("a", 1, "T1");
    const b = s("b", 2, "T2");
    const r = pickDraftSeries(
      [
        { studyUid: "S", series: b, virtual: false },
        { studyUid: "other", series: s("c", 3, "x"), virtual: false },
        { studyUid: "S", series: s("d", 4, "y"), virtual: true },
        { studyUid: "S", series: b, virtual: false },
        { studyUid: "S", series: a, virtual: false },
      ],
      "S",
    );
    expect(r.series.map((x) => x.seriesInstanceUid)).toEqual(["b", "a"]);
    expect(r.skipped).toEqual({ otherStudy: 1, virtual: 1, duplicate: 1 });
  });
});

describe("buildProtocol", () => {
  it("条件と配置を写し、知らないキーは残す。壊れた入力は理由を返す", () => {
    const all = [s("a", 1, "T1")];
    const built = buildProtocol("p-x", form(suggestSlots(all, all), { modality: " MR , CT ", studyText: "brain", gridPortrait: { rows: 2, cols: 1 } }), { note: "keep" });
    expect(built.ok && built.protocol.match).toEqual({ modality: ["MR", "CT"], studyDescriptionContains: "brain" });
    expect(built.ok && built.protocol.gridPortrait).toEqual({ rows: 2, cols: 1 });
    expect(built.ok && built.protocol.extra).toEqual({ note: "keep" });
    const bad = buildProtocol("p-x", form([{ by: "number", number: "", description: "", modality: "MR" }]));
    expect(bad.ok).toBe(false);
  });
});
