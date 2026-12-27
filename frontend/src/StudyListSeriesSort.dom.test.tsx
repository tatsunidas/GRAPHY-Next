// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// メイン画面のシリーズの表の列ソート（番号・モダリティ・説明・枚数）の煙テスト。
// 既定のまま（見出しを押さない）受け取った順で出ること、見出しで 昇順→降順→元の順 に巡回することを通す。
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Series, Study } from "./api";
import { I18nProvider } from "./i18n/i18n";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const study = { studyInstanceUid: "st1", patientId: "P1", patientName: "N", studyDate: "20260101", studyDescription: "d", modalitiesInStudy: ["CT"], numberOfInstances: 6 } as unknown as Study;
const mk = (uid: string, n: number | null, mod: string, desc: string | null, count: number): Series => ({
  seriesInstanceUid: uid, modality: mod, seriesNumber: n, seriesDescription: desc, sopClassUid: "1.2.840.10008.5.1.4.1.1.2", numberOfInstances: count,
});
// 番号なし・番号の重複・説明なしを含む（外部データを想定）。受け取った順 = a, b, c, d
const seriesList = [mk("a", 10, "CT", "Axial", 100), mk("b", 2, "MR", null, 9), mk("c", null, "CT", "Coronal", 30), mk("d", 2, "PT", "Axial 2", 9)];

vi.mock("./api", async (orig) => ({
  ...(await orig<typeof import("./api")>()),
  fetchStudies: async () => [study],
  fetchSeries: async () => seriesList,
  fetchReportStudyCounts: async () => ({}),
  fetchInstances: async () => [],
}));
vi.mock("./viewer/SeriesViewer", () => ({ SeriesViewer: () => null }));
vi.mock("./viewer/VideoViewer", () => ({ VideoViewer: () => null }));
vi.mock("./hooks/useListColumnCells", () => ({
  useStudyColumnCells: () => ({ cells: null }),
  useSeriesColumnCells: () => ({ cells: null }),
}));

import { StudyList } from "./StudyList";

let host: HTMLElement;
let root: Root;
const q = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = async (el: HTMLElement) => { await act(async () => { el.click(); }); };
const flush = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 30)); }); };
const order = () => [...host.querySelectorAll<HTMLElement>('[data-testid^="series-row-"]')].map((e) => e.dataset.testid!.replace("series-row-", ""));

beforeEach(async () => {
  localStorage.setItem("graphy.locale", "ja");
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root.render(createElement(I18nProvider, null, createElement(StudyList, { filters: {}, mode: "standalone" })));
  });
  await flush();
  await click(q("study-row-st1")!);
  await flush();
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe("StudyList: シリーズの表の列ソート", () => {
  it("既定は受け取った順。番号の見出しで 昇順（空は末尾）→降順（空は末尾）→元の順 に巡回する", async () => {
    expect(order()).toEqual(["a", "b", "c", "d"]);
    await click(q("series-sort-number")!);
    expect(order()).toEqual(["b", "d", "a", "c"]); // 2,2,10,空。同値（b と d）は受け取った順のまま
    await click(q("series-sort-number")!);
    expect(order()).toEqual(["a", "b", "d", "c"]); // 10,2,2,空（空は降順でも末尾）
    await click(q("series-sort-number")!);
    expect(order()).toEqual(["a", "b", "c", "d"]);
  });
  it("モダリティ・説明・枚数でも並べ替えられる（枚数は数値順、説明なしは末尾）", async () => {
    await click(q("series-sort-modality")!);
    expect(order()).toEqual(["a", "c", "b", "d"]); // CT,CT,MR,PT
    await click(q("series-sort-instanceCount")!);
    expect(order()).toEqual(["b", "d", "c", "a"]); // 9,9,30,100（文字列順なら 100 が先頭になる）
    await click(q("series-sort-description")!);
    expect(order()).toEqual(["a", "d", "c", "b"]); // Axial, Axial 2, Coronal, （説明なしは末尾）
  });
});
