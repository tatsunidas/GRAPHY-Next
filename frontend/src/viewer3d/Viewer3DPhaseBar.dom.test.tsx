// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n/i18n";
import { PhaseDirector, type PhaseBlockers } from "./phaseDirector";
import type { PhaseSource } from "./phaseVolumes";
import { Viewer3DPhaseBar, type PhaseMovieHost } from "./Viewer3DPhaseBar";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const G = { dims: [2, 2, 2] as [number, number, number], spacing: [1, 1, 1] as [number, number, number], origin: [0, 0, 0] as [number, number, number], direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
const sources: PhaseSource[] = [0, 1, 2].map((t) => ({ key: `t${t}`, label: `T${t + 1}`, studyUid: "S", seriesUid: "R", c: 0, t }));
const NONE: PhaseBlockers = { total: 0, objects: 0, measurements: 0, endo: false, bone: false };

let host: HTMLDivElement;
let root: Root;
let applied: number[];
let blockers: PhaseBlockers;
let discarded: number;

function mount(hold = true, movie?: PhaseMovieHost) {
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
  act(() => root.render(<I18nProvider><Viewer3DPhaseBar director={dir} sources={sources} defaultFps={10} movie={movie} /></I18nProvider>));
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

  describe("MP4 書き出し", () => {
    type H = PhaseMovieHost & { saved: Uint8Array[] };
    const host = (over: Partial<PhaseMovieHost> = {}): H => {
      const saved: Uint8Array[] = [];
      return { saved, capture: async () => Uint8Array.of(1), encode: async () => Uint8Array.of(7), save: async (b: Uint8Array) => { saved.push(b); return { ok: true }; }, block: null, ...over };
    };
    it("押すと全時相を撮って保存し、元の時相へ戻る", async () => {
      const h = host();
      const dir = mount(true, h);
      await act(async () => q("viewer3d-phase-next")!.click());
      await flush();
      await act(async () => q("viewer3d-phase-export")!.click());
      await flush();
      await flush();
      expect(h.saved.length).toBe(1);
      expect(dir.getState().index).toBe(1);
      expect(q("viewer3d-phase-export-progress")).toBeNull();
    });
    it("書き出し中は進捗が出て、［中止］で保存されず元の時相に戻る", async () => {
      let release: (() => void) | undefined;
      const h = host({ capture: () => new Promise((r) => { release = () => r(Uint8Array.of(1)); }) });
      const dir = mount(true, h);
      await act(async () => q("viewer3d-phase-export")!.click());
      await flush();
      expect(q("viewer3d-phase-export-progress")).not.toBeNull();
      expect(q("viewer3d-phase-export-progress")!.textContent).toMatch(/\d+ \/ 3/);
      expect(q("viewer3d-phase-export-progress")!.textContent).not.toMatch(/[{}]/);
      await act(async () => q("viewer3d-phase-export-cancel")!.click());
      await act(async () => release?.());
      await flush();
      await flush();
      expect(h.saved.length).toBe(0);
      expect(dir.getState().index).toBe(0);
      expect(q("viewer3d-phase-export-progress")).toBeNull();
    });
    const exportAndWait = async () => {
      await act(async () => q("viewer3d-phase-export")!.click());
      await flush();
      await flush();
    };
    it("成功すると結果がバーに出て、時間が経つと消える（3D の窓にはトーストの表示先が無い）", async () => {
      vi.useFakeTimers();
      try {
        mount(true, host());
        await act(async () => { q("viewer3d-phase-export")!.click(); await vi.advanceTimersByTimeAsync(50); });
        expect(q("viewer3d-phase-export-msg")?.getAttribute("data-kind")).toBe("done");
        await act(async () => { vi.advanceTimersByTime(4100); });
        expect(q("viewer3d-phase-export-msg")).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });
    it("ffmpeg が無い（422）と、その旨がバーに出て残り、×で閉じられる", async () => {
      const err = Object.assign(new Error("ffmpeg"), { status: 422 });
      mount(true, host({ encode: async () => { throw err; } }));
      await exportAndWait();
      expect(q("viewer3d-phase-export-msg")?.getAttribute("data-kind")).toBe("needs-ffmpeg");
      expect(q("viewer3d-phase-export-msg")!.textContent).toContain("ffmpeg");
      await act(async () => q("viewer3d-phase-export-msg-close")!.click());
      expect(q("viewer3d-phase-export-msg")).toBeNull();
    });
    it("それ以外の失敗（500）は「書き出せませんでした」。中止では何も出ない", async () => {
      mount(true, host({ encode: async () => { throw Object.assign(new Error("x"), { status: 500 }); } }));
      await exportAndWait();
      expect(q("viewer3d-phase-export-msg")?.getAttribute("data-kind")).toBe("failed");
    });
    it("画素から作った物があるときは押せない", async () => {
      blockers = { total: 1, objects: 1, measurements: 0, endo: false, bone: false };
      mount(true, host());
      expect((q("viewer3d-phase-export") as HTMLButtonElement).disabled).toBe(true);
    });
    it("block（パストレース中など）があるときは押せず、理由が title に出る", async () => {
      mount(true, host({ block: "no" }));
      expect((q("viewer3d-phase-export") as HTMLButtonElement).disabled).toBe(true);
      expect(q("viewer3d-phase-export")!.title).toBe("no");
    });
  });

  describe("再生の実際の速さの表示", () => {
    const setActual = (dir: PhaseDirector, patch: { playing: boolean; actualFps: number | null }) =>
      act(() => (dir as unknown as { set: (p: object) => void }).set(patch));
    it("間に合っているときは数字だけ。設定の 85% 未満なら警告（data-late）を出す。測れていない間と停止中は出ない", async () => {
      const dir = mount();
      expect(q("viewer3d-phase-actual")).toBeNull();
      setActual(dir, { playing: true, actualFps: null });
      expect(q("viewer3d-phase-actual")).toBeNull();
      setActual(dir, { playing: true, actualFps: 9.6 }); // 設定は 10
      expect(q("viewer3d-phase-actual")!.dataset.late).toBe("0");
      expect(q("viewer3d-phase-actual")!.textContent).toMatch(/9\.6 fps/);
      expect(q("viewer3d-phase-actual")!.textContent).not.toMatch(/[{}]/);
      setActual(dir, { playing: true, actualFps: 2.2 });
      expect(q("viewer3d-phase-actual")!.dataset.late).toBe("1");
      expect(q("viewer3d-phase-actual")!.textContent).toMatch(/2\.2 fps.*10/);
      expect(q("viewer3d-phase-actual")!.title).toMatch(/\d+ ms/);
      setActual(dir, { playing: false, actualFps: null });
      expect(q("viewer3d-phase-actual")).toBeNull();
    });
  });
});
