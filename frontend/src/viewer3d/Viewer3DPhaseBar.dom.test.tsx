// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { I18nProvider } from "../i18n/i18n";
import { PhaseDirector, type PhaseBlockers } from "./phaseDirector";
import type { PhaseSource } from "./phaseVolumes";
import { Viewer3DPhaseBar } from "./Viewer3DPhaseBar";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const G = { dims: [2, 2, 2] as [number, number, number], spacing: [1, 1, 1] as [number, number, number], origin: [0, 0, 0] as [number, number, number], direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
const sources: PhaseSource[] = [0, 1, 2].map((t) => ({ key: `t${t}`, label: `T${t + 1}`, studyUid: "S", seriesUid: "R", c: 0, t }));
const NONE: PhaseBlockers = { total: 0, objects: 0, measurements: 0, endo: false, bone: false };

let host: HTMLDivElement;
let root: Root;
let applied: number[];
let blockers: PhaseBlockers;
let discarded: number;

function mount(hold = true) {
  const dir = new PhaseDirector({
    sources, startIndex: 0, hold,
    ensure: async (i) => `v${i}`,
    read: (id) => ({ values: Float32Array.of(Number(id.slice(1))), geom: G }),
    currentGeom: () => G,
    apply: (i) => applied.push(i),
    release: () => undefined,
    blockers: () => blockers,
    discard: () => discarded++,
  });
  dir.setStartVolume("v0");
  act(() => root.render(<I18nProvider><Viewer3DPhaseBar director={dir} sources={sources} defaultFps={10} /></I18nProvider>));
  return dir;
}
const q = (id: string) => host.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

describe("Viewer3DPhaseBar", () => {
  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    applied = [];
    blockers = NONE;
    discarded = 0;
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it("▶ で次の時相へ進み、位置と見出しが変わる。先頭では ◀ が使えない", async () => {
    mount();
    expect(q("viewer3d-phase-pos")?.textContent).toBe("1 / 3");
    expect((q("viewer3d-phase-prev") as HTMLButtonElement).disabled).toBe(true);
    await act(async () => q("viewer3d-phase-next")!.click());
    await flush();
    expect(applied).toEqual([1]);
    expect(q("viewer3d-phase-pos")?.textContent).toBe("2 / 3");
    expect(q("viewer3d-phase-label")?.textContent).toBe("T2");
  });

  it("画素から作った物があると、同意の欄が出る。［やめる］なら変わらず、［破棄して変える］なら捨てて変わる", async () => {
    blockers = { total: 2, objects: 1, measurements: 1, endo: false, bone: false };
    mount();
    await act(async () => q("viewer3d-phase-next")!.click());
    await flush();
    expect(q("viewer3d-phase-blocked")).not.toBeNull();
    expect(applied).toEqual([]);
    await act(async () => q("viewer3d-phase-keep")!.click());
    expect(q("viewer3d-phase-blocked")).toBeNull();
    expect(q("viewer3d-phase-pos")?.textContent).toBe("1 / 3");
    await act(async () => q("viewer3d-phase-next")!.click());
    await flush();
    await act(async () => q("viewer3d-phase-discard")!.click());
    await flush();
    expect(discarded).toBe(1);
    expect(applied).toEqual([1]);
    expect(q("viewer3d-phase-blocked")).toBeNull();
  });

  it("保持しない設定では再生ボタンが使えず、理由が title に出る", () => {
    mount(false);
    const play = q("viewer3d-phase-play") as HTMLButtonElement;
    expect(play.disabled).toBe(true);
    expect(play.title.length).toBeGreaterThan(10);
  });

  it("操作すると先読みが始まり、終わると再生が使える", async () => {
    mount();
    expect((q("viewer3d-phase-play") as HTMLButtonElement).disabled).toBe(true);
    await act(async () => q("viewer3d-phase-next")!.click());
    await flush();
    await flush();
    expect((q("viewer3d-phase-play") as HTMLButtonElement).disabled).toBe(false);
  });
});
