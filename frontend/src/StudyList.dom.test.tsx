// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// メイン画面のシリーズ一覧の複数チェック（3D を時相として開く入口）の煙テスト。
// 既定のまま: スタディを選ぶと一覧が出て、行頭のチェックを足すと onCheckedSeriesChange に一覧の順で渡る。
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Series, Study } from "./api";
import { I18nProvider } from "./i18n/i18n";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const study = { studyInstanceUid: "st1", patientId: "P1", patientName: "N", studyDate: "20260101", studyDescription: "d", modalitiesInStudy: ["MR"], numberOfInstances: 6 } as unknown as Study;
const mk = (uid: string, n: number): Series => ({ seriesInstanceUid: uid, modality: "MR", seriesNumber: n, seriesDescription: `ph${n}`, sopClassUid: "1.2.840.10008.5.1.4.1.1.4", numberOfInstances: 2 });
const seriesList = [mk("s1", 1), mk("s2", 2), mk("s3", 3)];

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
const q = (id: string) => host.querySelector<HTMLInputElement>(`[data-testid="${id}"]`);
const click = async (el: HTMLElement) => { await act(async () => { el.click(); }); };
const flush = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 30)); }); };

beforeEach(() => {
  localStorage.setItem("graphy.locale", "ja");
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe("StudyList: シリーズの複数チェック", () => {
  it("行頭のチェックで複数選べ、行の選択（クリック）とは独立。全選択・解除もできる", async () => {
    const checked: Series[][] = [];
    const selected: Array<Series | null> = [];
    await act(async () => {
      root.render(createElement(I18nProvider, null, createElement(StudyList, {
        filters: {}, mode: "standalone",
        onCheckedSeriesChange: (s: Series[]) => checked.push(s),
        onSelectSeries: (s: Series | null) => selected.push(s),
      })));
    });
    await flush();
    await click(q("study-row-st1")!);
    await flush();
    expect(q("series-check-s1")).not.toBeNull();
    const last = () => checked[checked.length - 1].map((s) => s.seriesInstanceUid);
    await click(q("series-check-s3")!);
    await click(q("series-check-s1")!);
    expect(last()).toEqual(["s1", "s3"]); // 選んだ順ではなく一覧の順
    // チェックしても行は選択されない（クリックと独立）
    expect(selected.filter((s) => s?.seriesInstanceUid === "s1" || s?.seriesInstanceUid === "s3")).toEqual([]);
    await click(q("series-check-all")!);
    expect(last()).toEqual(["s1", "s2", "s3"]);
    await click(q("series-check-all")!);
    expect(last()).toEqual([]);
  });
  it("スタディの選択を外すと、シリーズの一覧（チェック欄）ごと消える", async () => {
    const checked: Series[][] = [];
    await act(async () => {
      root.render(createElement(I18nProvider, null, createElement(StudyList, { filters: {}, mode: "standalone", onCheckedSeriesChange: (s: Series[]) => checked.push(s) })));
    });
    await flush();
    await click(q("study-row-st1")!);
    await flush();
    await click(q("series-check-s2")!);
    expect(checked[checked.length - 1].map((s) => s.seriesInstanceUid)).toEqual(["s2"]);
    await click(q("study-row-st1")!); // 選択解除
    await flush();
    expect(q("series-check-s2")).toBeNull();
  });
});
