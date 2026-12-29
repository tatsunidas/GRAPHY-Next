// @vitest-environment jsdom
import { useCallback, useState } from "react";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Series, Study } from "../api";
import { I18nProvider } from "../i18n/i18n";
import { bindCrossPointViewport, pickCrossPoint, registerCrossPointTile, resetCrossPointForTest } from "../viewer/crossPoint";
import { getPriorLink, resetPriorLinksForTest, rigidFromMatrix } from "../viewer/priorLink";
import { usePriorCompare, type PriorTile } from "./PriorCompare";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
let host: HTMLDivElement | null = null;
function render(el: ReactElement) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(el));
}
function cleanup() {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = null;
}
const query = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
const screen = {
  queryByTestId: query,
  getByTestId: (id: string) => {
    const e = query(id);
    if (!e) throw new Error(`no element: ${id}`);
    return e;
  },
  findByTestId: async (id: string) => {
    await waitFor(() => expect(query(id)).not.toBeNull());
    return query(id)!;
  },
};
async function waitFor(check: () => void) {
  for (let i = 0; ; i++) {
    try {
      check();
      return;
    } catch (e) {
      if (i > 100) throw e;
      await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    }
  }
}
const fireEvent = {
  click: (e: HTMLElement) => act(() => { e.click(); }),
  mouseUp: (w: Window) => act(() => { w.dispatchEvent(new MouseEvent("mouseup")); }),
  mouseDown: (w: Window) => act(() => { w.dispatchEvent(new MouseEvent("mousedown")); }),
};

const study = (uid: string, patientId: string, date: string): Study => ({
  studyInstanceUid: uid, patientId, patientName: "N", studyDate: date, studyDescription: "CT chest", modality: "CT", numberOfInstances: 1,
});
const series = (uid: string): Series => ({
  seriesInstanceUid: uid, modality: "CT", seriesNumber: 2, seriesDescription: "Chest", sopClassUid: null, numberOfInstances: 20,
});

const h = vi.hoisted(() => ({ studies: [] as unknown[], settings: {} as Record<string, string>, result: null as unknown, aligned: 0 }));
vi.mock("../patientStudies", () => ({ fetchStudiesOfPatient: async () => h.studies }));
vi.mock("../settings/settingsApi", () => ({ fetchSettings: async () => h.settings }));
vi.mock("../api", async (orig) => ({ ...(await orig<typeof import("../api")>()), fetchInstances: async () => [] }));
vi.mock("../viewer/priorCompareRun", () => ({
  pickPriorSeries: async () => series("pri"),
  alignPrior: () => {
    h.aligned++;
    return { promise: Promise.resolve(h.result), cancel: () => {} };
  },
  forgetRecord: async () => {},
}));

const current = study("S-now", "P1", "20261220");
const older = study("S-old", "P1", "20260615");
const log: string[] = [];

function register(tile: PriorTile) {
  const uid = tile.series.seriesInstanceUid;
  registerCrossPointTile({
    id: uid, group: "P1", forUid: `F-${uid}`, studyUid: tile.study.studyInstanceUid, seriesUid: uid,
    getState: () => ({ index: 0, nZ: 2, normal: [0, 0, 1], ipps: [[0, 0, 0], [0, 0, 5]] }),
    applyIndex: () => {}, syncOn: () => false,
  });
  bindCrossPointViewport(`vp-${uid}`, uid);
}

function Harness({ patientId = "P1" }: { patientId?: string }) {
  const first: PriorTile = { id: "S-now|cur", study: { ...current, patientId }, series: series("cur"), instances: [], syncEnabled: false, virtual: false };
  const [tiles, setTiles] = useState<PriorTile[]>(() => {
    register(first);
    return [first];
  });
  const insertAfter = useCallback((_pk: string, targetId: string, s: Study, se: Series) => {
    const tile: PriorTile = { id: `${s.studyInstanceUid}|${se.seriesInstanceUid}`, study: s, series: se, instances: [], syncEnabled: false, virtual: false };
    log.push(`insert after ${targetId}`);
    register(tile);
    setTiles((prev) => [...prev, tile]);
  }, []);
  const setSync = useCallback((_pk: string, id: string, enabled: boolean) => {
    if (enabled) log.push(`sync ${id}`);
    setTiles((prev) => prev.map((t) => (t.id === id ? { ...t, syncEnabled: enabled } : t)));
  }, []);
  const prior = usePriorCompare({ mode: "standalone", patientKey: "P1", patients: [{ patientKey: "P1", tiles }], insertAfter, setSync, notify: (m) => log.push(m) });
  return <>{prior.bar(() => log.push("tool"))}</>;
}
const mount = (patientId?: string) => render(<I18nProvider><Harness patientId={patientId} /></I18nProvider>);
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 10)); });

beforeEach(() => {
  localStorage.setItem("graphy.locale", "ja");
  h.studies = [current, older];
  h.settings = {};
  h.aligned = 0;
  log.length = 0;
});
afterEach(() => {
  cleanup();
  resetCrossPointForTest();
  resetPriorLinksForTest();
});

const ok = () => ({
  kind: "ok",
  current: { studyUid: "S-now", seriesUid: "cur", forUid: "F-cur" },
  prior: { studyUid: "S-old", seriesUid: "pri", forUid: "F-pri" },
  transform: rigidFromMatrix([1, 0, 0, 3, 0, 1, 0, 0, 0, 0, 1, 12, 0, 0, 0, 1], [0, 0, 0]),
  anchor: [0, 0, 0], fromRecord: false, saved: null,
});

describe("前回検査の帯", () => {
  it("帯を出し、既定では自動で並べない。押すと右へ足して、前回→今回の順に同期を入れる", async () => {
    h.result = ok();
    mount();
    await screen.findByTestId("prior-banner");
    await flush();
    expect(h.aligned).toBe(0);
    expect(screen.getByTestId("prior-banner-study").textContent).toContain("188 日前");
    fireEvent.click(screen.getByTestId("prior-compare"));
    const synced = await screen.findByTestId("prior-synced");
    await waitFor(() => expect(log).toEqual(["insert after S-now|cur", "sync S-old|pri", "sync S-now|cur"]));
    expect(synced.textContent).toContain("右 3.0・後 0.0・足 12.0");
    expect(getPriorLink("prior:P1")?.kind).toBe("registration");
    fireEvent.click(screen.getByTestId("prior-unlink"));
    expect(getPriorLink("prior:P1")).toBeNull();
    expect(screen.getByTestId("prior-off")).toBeTruthy();
  });

  it("自動の設定が入なら押さずに並べる", async () => {
    h.settings = { "viewer.priorAutoCompare": "true" };
    h.result = ok();
    mount();
    await screen.findByTestId("prior-synced");
    expect(h.aligned).toBe(1);
  });

  it("患者 ID が空なら帯を出さない。一部だけ同じ ID の検査も候補にしない", async () => {
    h.studies = [study("S-x", "P10", "20260101")];
    mount();
    await flush();
    expect(screen.queryByTestId("prior-banner")).toBeNull();
    cleanup();
    h.studies = [older];
    mount("");
    await flush();
    expect(screen.queryByTestId("prior-banner")).toBeNull();
  });

  it("失敗したら同期せず、2 点を指してボタンを離すと平行移動で同期する", async () => {
    h.result = { kind: "failed", reason: "similarity" };
    mount();
    fireEvent.click(await screen.findByTestId("prior-compare"));
    const failed = await screen.findByTestId("prior-failed");
    expect(failed.getAttribute("data-reason")).toBe("similarity");
    expect(log.some((l) => l.startsWith("sync"))).toBe(false);
    act(() => { pickCrossPoint("vp-cur", [10, 10, 0]); });
    fireEvent.mouseUp(window);
    expect(screen.getByTestId("prior-pick-current").textContent).toBe("今回: 指しました");
    expect(getPriorLink("prior:P1")).toBeNull();
    // ドラッグ中（押したまま）は当てない。離したら当てる。
    fireEvent.mouseDown(window);
    act(() => { pickCrossPoint("vp-pri", [30, 30, 0]); });
    expect(getPriorLink("prior:P1")).toBeNull();
    fireEvent.mouseUp(window);
    expect(getPriorLink("prior:P1")?.kind).toBe("manual");
  });

  it("離した後に点が届く（すぐのクリック）場合も当てる", async () => {
    h.result = { kind: "failed", reason: "similarity" };
    mount();
    fireEvent.click(await screen.findByTestId("prior-compare"));
    await screen.findByTestId("prior-failed");
    for (const [vp, p] of [["vp-cur", [10, 10, 0]], ["vp-pri", [14, 7, 0]]] as const) {
      fireEvent.mouseDown(window);
      fireEvent.mouseUp(window);
      act(() => { pickCrossPoint(vp, [...p]); });
    }
    const synced = await screen.findByTestId("prior-synced");
    expect(synced.getAttribute("data-kind")).toBe("manual");
    expect(screen.getByTestId("prior-manual-note")).toBeTruthy();
    expect(Array.from(getPriorLink("prior:P1")!.transform.matrix).filter((_, i) => i % 4 === 3 && i < 12)).toEqual([4, -3, 0]);
    await waitFor(() => expect(log.filter((l) => l.startsWith("sync"))).toEqual(["sync S-old|pri", "sync S-now|cur"]));
  });
});
