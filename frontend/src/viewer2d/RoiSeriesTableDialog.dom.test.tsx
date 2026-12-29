// @vitest-environment jsdom
/*
 * 「複数シリーズの表」の DOM 煙テスト。偽物は ROI の読み取り・保管庫の一覧・ボリュームの読み込みだけで、
 * 当てる計算と比較は本物。既定のまま［表を作る］まで通し、値・理由の行・CSV を見る。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const FOR = "1.2.3";
const square = (col: number, row: number) =>
  [[col - 0.4, row - 0.4], [col + 1.4, row - 0.4], [col + 1.4, row + 1.4], [col - 0.4, row + 1.4]].map(([x, y]) => [x, y, 0]);
const source = (uid: string, name: string, col: number) => ({
  uid, name, studyUid: "st", seriesUid: "s1", slice: 1, c: 0, t: 0, problem: null,
  frameOfReferenceUid: FOR, verticesLps: square(col, 1), areaMm2: 3.24,
});
vi.mock("./roiSeriesRoi", () => ({ readRoiSources: () => [source("a", "対象", 1), source("b", "参照", 4)] }));
vi.mock("../patientStudies", () => ({
  fetchStudiesOfPatient: vi.fn(async () => [{ studyInstanceUid: "st", patientId: "P1", patientName: "PHANTOM", studyDate: "20261229" }]),
  fetchStudiesOfNameWithoutId: vi.fn(async () => []),
}));
const series = (uid: string, n: number, modality = "CT") => ({ seriesInstanceUid: uid, seriesNumber: n, modality, seriesDescription: `recon${n}`, sopClassUid: null });
vi.mock("../api", () => ({
  fetchSeries: vi.fn(async () => [series("s1", 1), series("s2", 2), series("s3", 3), series("mr", 4, "MR"), series("seg", 5, "SEG")]),
  fetchSeriesLayout: vi.fn(async () => null),
}));
// 8×8×1。対象の 2×2 は target、参照の 2×2 は reference、ほかは 0。
const volume = (seriesUid: string, frame: string, target: number, reference: number) => {
  const data = new Float32Array(64);
  for (const y of [1, 2]) for (const x of [1, 2]) data[y * 8 + x] = target;
  for (const y of [1, 2]) for (const x of [4, 5]) data[y * 8 + x] = reference;
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  return { data, dims: [8, 8, 1], indexToWorld: identity, worldToIndex: identity, frameOfReferenceUid: frame, modality: "CT", unit: "HU", seriesUid, studyUid: "st" };
};
const load = vi.fn(async (_m: unknown, _r: unknown, ref: { seriesUid: string }) =>
  ref.seriesUid === "s1" ? volume("s1", FOR, 48, 12) : ref.seriesUid === "s2" ? volume("s2", FOR, 45, 12) : volume("s3", "9.9", 1, 1));
vi.mock("../plugins/pluginVolumeApi", () => ({ loadPluginVolume: load, NonUniformSliceSpacingError: class extends Error {} }));

let host: HTMLDivElement;
let root: Root;
const q = <T extends Element = HTMLElement>(id: string) => document.body.querySelector<T & HTMLElement>(`[data-testid="${id}"]`)!;
const all = (id: string) => [...document.body.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
const flush = async () => {
  for (let i = 0; i < 5; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
};
const click = async (el: HTMLElement) => {
  await act(async () => { el.click(); });
  await flush();
};

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("RoiSeriesTableDialog", () => {
  it("既定のまま表を作る: 値・比・理由の行・CSV", async () => {
    const copied: string[] = [];
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (s: string) => void copied.push(s) } });
    const { I18nProvider } = await import("../i18n/i18n");
    const { RoiSeriesTableDialog } = await import("./RoiSeriesTableDialog");
    await act(async () => {
      root.render(createElement(I18nProvider, null, createElement(RoiSeriesTableDialog, {
        mode: "standalone", patientKey: "P1", roiUids: ["a", "b"], preselected: ["b"], onClose: () => {},
        shownSeries: [{ patientKey: "P1", seriesUid: "s1", study: { studyInstanceUid: "st", patientId: "P1" } as never }],
      })));
    });
    await flush();

    // 画像でないシリーズ（SEG）は出ない。既定は、ROI を描いたシリーズと同じ種類だけ
    const checks = [...document.body.querySelectorAll<HTMLInputElement>('[data-testid^="roi-series-check-"]')];
    expect(checks.map((c) => [c.dataset.testid, c.checked])).toEqual([
      ["roi-series-check-s1", true], ["roi-series-check-s2", true], ["roi-series-check-s3", true], ["roi-series-check-mr", false],
    ]);
    expect(q<HTMLSelectElement>("roi-series-a").value).toBe("a");
    expect(q<HTMLSelectElement>("roi-series-b").value).toBe("b");

    await click(q("roi-series-build"));
    const rows = all("roi-series-row");
    expect(rows).toHaveLength(3);
    const cellsOf = (row: HTMLElement) => [...row.querySelectorAll('[data-testid="roi-series-cell-value"]')].map((e) => e.textContent);
    expect(cellsOf(rows[0])).toEqual(["48", "12"]);
    expect(cellsOf(rows[1])).toEqual(["45", "12"]);
    expect(rows[0].querySelector('[data-testid="roi-series-ratio"]')!.textContent).toBe("4");
    expect(rows[1].querySelector('[data-testid="roi-series-ratio"]')!.textContent).toBe("3.75");
    expect(rows[2].querySelector('[data-testid="roi-series-reason"]')!.textContent).toContain("frame of reference");
    expect(rows[2].querySelector('[data-testid="roi-series-cell-value"]')).toBeNull();

    await click(q("roi-series-copy"));
    const lines = copied[0].split("\r\n");
    expect(lines).toHaveLength(1 + 3 * 2);
    const header = lines[0].split(",");
    const at = (line: string, column: string) => line.split(",")[header.indexOf(column)];
    expect([at(lines[1], "role"), at(lines[1], "mean"), at(lines[1], "ratio")]).toEqual(["A", "48", "4"]);
    expect([at(lines[2], "role"), at(lines[2], "mean"), at(lines[2], "ratio")]).toEqual(["B", "12", ""]);
    expect(at(lines[5], "mean")).toBe("");
    expect(at(lines[5], "reason")).toContain("frame of reference");
    expect(copied[0]).not.toContain("PHANTOM");

    await click(q("roi-series-back"));
    expect(q("roi-series-build")).not.toBeNull();
  });
});
