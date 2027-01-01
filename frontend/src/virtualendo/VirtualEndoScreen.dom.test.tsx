// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 仮想内視鏡ウィンドウの煙テスト: 起動コンテキストなし（エラー）→ 読込中 → 正常（断面 3 面＋内視鏡）を通し、
// 既定のままスライス送り・十字線の移動・W/L・内視鏡パネルの最大化・左右パネルの開閉（保存）・メニューを操作する。
// ボリュームの読み込みと 3D 表示（WebGL）は偽物に差し替える。
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppStatus } from "../api";
import { I18nProvider } from "../i18n/i18n";
import type { ResliceVolume } from "../viewer/reslice";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const vol: ResliceVolume = { data: new Float32Array(20 * 16 * 10), dimensions: [20, 16, 10], spacing: [1, 1, 2], origin: [0, 0, 0], direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
const loadSpy = vi.fn();
const encodeSpy = vi.fn();
const savedFiles: { name: string; n: number }[] = [];
const savedBytes: Uint8Array[] = [];
// 経路の保存先の偽物（版つき。実装と同じく、版が違う保存は 409）
const server = { json: null as string | null, version: null as number | null, gets: 0, puts: [] as { json: string; pathCount: number; version: number | null }[], failNext: 0 };
const segApi = { series: [] as { seriesInstanceUid: string; modality: string }[], head: null as unknown, frames: null as unknown };
vi.mock("../api", async (orig) => ({
  ...(await orig<object>()),
  encodeFramesMp4: (...a: unknown[]) => encodeSpy(...a),
  fetchSeries: async () => segApi.series,
  listDicomSegInstances: async () => [{ sopInstanceUid: "seg-sop", name: "SEG" }],
  readDicomSegSegments: async () => segApi.head,
  readDicomSeg: async () => segApi.frames,
}));
// 表面表示: 面の計算（別スレッド）と、3D 表示へ置く物体は偽物
const surfaceJobs: { threshold: number; dims: number[]; resolve: (v: unknown) => void; reject: (e: unknown) => void; aborted: boolean }[] = [];
vi.mock("../viewer/thresholdSurfaceClient", () => ({
  runSurfaceInWorker: (_data: unknown, geom: { dims: number[] }, opts: { threshold: number }) => {
    const job = { threshold: opts.threshold, dims: geom.dims, resolve: (_v: unknown): void => undefined, reject: (_e: unknown): void => undefined, aborted: false };
    const promise = new Promise((res, rej) => { job.resolve = res; job.reject = rej; });
    surfaceJobs.push(job);
    return { promise, abort: () => { job.aborted = true; } };
  },
}));
const surfaceColors: string[] = [];
const surfaceOpacities: number[] = [];
// main の中継から来る命令（外部 AI クライアント）の口
const viewerCmd = { cb: null as ((c: unknown) => void) | null, results: [] as { reqId: string; r: unknown }[] };
vi.mock("./surfaceActor", () => ({ SURFACE_GRAY: "#d9d9d9", makeSurfaceActor: (_s: unknown, hex: string) => (surfaceColors.push(hex), { actor: { id: surfaceColors.length }, setColor: (h: string) => void surfaceColors.push(h), setOpacity: (o: number) => void surfaceOpacities.push(o) }) }));
vi.mock("../viewer/maskBridge", () => ({ requestRemoteRois: async () => [], requestRemoteMaskFrames: async () => null }));
vi.mock("./pathApi", async () => {
  const { HttpError } = await import("../http");
  const dto = () => ({ seriesUid: "1.2.3", json: server.json, pathCount: 0, updatedAt: null, version: server.version });
  return {
    fetchEndoPaths: async () => (server.gets++, dto()),
    saveEndoPaths: async (_uid: string, json: string, pathCount: number, version: number | null) => {
      server.puts.push({ json, pathCount, version });
      if (server.failNext) throw new HttpError("backend down", server.failNext);
      if (version !== server.version) throw new HttpError("版が違います", 409);
      server.json = json;
      server.version = (server.version ?? 0) + 1;
      return dto();
    },
  };
});
vi.mock("../desktopBridge", async (orig) => ({ ...(await orig<object>()), desktop: () => ({ onViewerCmd: (cb: (c: unknown) => void) => ((viewerCmd.cb = cb), () => void (viewerCmd.cb = null)), viewerCmdResult: (reqId: string, r: unknown) => void viewerCmd.results.push({ reqId, r }), saveFile: async (p: { defaultName: string; bytes: Uint8Array }) => (savedFiles.push({ name: p.defaultName, n: p.bytes.length }), savedBytes.push(p.bytes), { ok: true }) }) }));
vi.mock("./loadVolume", () => ({ loadVirtualEndoVolume: (...a: unknown[]) => loadSpy(...a), dataRange: () => [-1000, 3000] as [number, number] }));
const sceneActors: unknown[] = [];
const fakeView = { setMode: vi.fn(), setRotateMode: vi.fn(), setAxesEnabled: vi.fn(), resize: vi.fn(), destroy: vi.fn(), snapOrientation: vi.fn(), getCinematic: vi.fn(() => ({ enabled: false })), setCinematic: vi.fn(), setOpacityPoints: vi.fn(), setColorLut: vi.fn(), captureFrame: vi.fn(async () => Uint8Array.of(1, 2, 3)), setWindowLevel: vi.fn(), getSceneParts: vi.fn(() => ({ renderer: { addActor: (a: unknown) => void sceneActors.push(a), removeActor: (a: unknown) => void sceneActors.splice(sceneActors.indexOf(a), 1) }, render: () => undefined })) };
// 内視鏡のカメラの偽物: 経路（Centerline3D）の上の位置と接線だけを本物の計算で返す。描画はしない。
interface FakeCtrl { arc: number; playing: boolean; fov: number; destroyed: boolean; length: number }
const ctrls: FakeCtrl[] = [];
vi.mock("../viewer/endoscopy", () => ({
  createEndoController: (_deps: unknown, cl: { getTotalLength(): number; frameAt(a: number, m: string): { position: number[]; tangent: number[]; normal: number[] } }) => {
    const me: FakeCtrl = { arc: 0, playing: false, fov: 60, destroyed: false, length: cl.getTotalLength() };
    ctrls.push(me);
    const subs = new Set<(s: unknown) => void>();
    let look: number[] | null = null;
    const state = () => ({ active: true, u: me.length > 0 ? me.arc / me.length : 0, playing: me.playing, fovDeg: me.fov, arrow: [0, 1] as [number, number], lengthMm: me.length });
    const emit = () => subs.forEach((f) => f(state()));
    return {
      start: () => undefined,
      stop: () => undefined,
      pause: () => { me.playing = false; },
      setArcMm: (mm: number) => { me.arc = Math.min(me.length, Math.max(0, mm)); look = null; emit(); },
      setLookDirection: (d: number[]) => { look = d; emit(); },
      getPose: () => { const f = cl.frameAt(me.arc, "ROTATION_MINIMIZING"); return { position: f.position, forward: look ?? f.tangent, up: f.normal, fovDeg: me.fov, arcMm: me.arc, lengthMm: me.length }; },
      setFovDeg: (f: number) => { me.fov = f; },
      setSpeedPct: () => undefined,
      jumpStart: () => { me.arc = 0; emit(); },
      jumpEnd: () => { me.arc = me.length; emit(); },
      togglePlay: () => { me.playing = !me.playing; emit(); },
      isPlaying: () => me.playing,
      resetLook: () => { look = null; emit(); },
      getState: state,
      onChange: (cb: (s: unknown) => void) => { subs.add(cb); return () => subs.delete(cb); },
      destroy: () => { me.destroyed = true; },
    };
  },
}));
const createSpy = vi.fn(() => fakeView);
vi.mock("../viewer/vtkVolumeView", () => ({
  vtkImageDataFromVolume: () => ({}),
  createVtkVolumeView: (...a: unknown[]) => createSpy(...(a as [])),
  isWebGLContextUnavailable: () => false,
}));

import { VirtualEndoScreen } from "./VirtualEndoScreen";
import { VIRTUAL_ENDO_CTX_KEY } from "./virtualEndoCtx";

let status = { mode: "standalone" } as AppStatus;
const loaded = {
  volumeId: "v1", vol, series: { seriesInstanceUid: "1.2.3" }, title: "CHEST 1.0", scheme: "biped", wl: { center: 40, width: 400 }, tiltDeg: null,
  studyUid: "1.2", c: 0, t: 0, frameOfReferenceUid: "1.2.9",
  geom: { dims: [20, 16, 10], spacing: [1, 1, 2], origin: [0, 0, 0], direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
};
const ros: (() => void)[] = [];
let mount: HTMLDivElement;
let root: Root;
const q = (id: string) => mount.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const text = (id: string) => q(id)?.textContent ?? "";
const flush = () => act(async () => void (await Promise.resolve()));
async function render(): Promise<void> {
  await act(async () => root.render(createElement(I18nProvider, null, createElement(VirtualEndoScreen, { status }))));
  await flush();
}
function ptr(type: string, x: number, y: number, button = 0): MouseEvent {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button });
  Object.defineProperty(e, "pointerId", { value: 1 });
  return e;
}

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("graphy.locale", "ja");
  loadSpy.mockReset();
  encodeSpy.mockReset();
  savedFiles.length = 0;
  savedBytes.length = 0;
  status = { mode: "standalone" } as AppStatus;
  Object.assign(server, { json: null, version: null, gets: 0, puts: [], failNext: 0 });
  Object.assign(segApi, { series: [], head: null, frames: null });
  surfaceJobs.length = 0;
  viewerCmd.results.length = 0;
  surfaceColors.length = 0;
  surfaceOpacities.length = 0;
  localStorage.removeItem("graphy-virtualendo-surface-opacity");
  sceneActors.length = 0;
  ctrls.length = 0;
  createSpy.mockClear();
  Object.values(fakeView).forEach((f) => f.mockClear());
  ros.length = 0;
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
    constructor(cb: () => void) {
      ros.push(cb);
    }
    observe() {}
    disconnect() {}
  };
  HTMLElement.prototype.setPointerCapture = () => undefined;
  HTMLCanvasElement.prototype.getContext = (() => null) as unknown as HTMLCanvasElement["getContext"];
  mount = document.createElement("div");
  document.body.append(mount);
  root = createRoot(mount);
});
afterEach(() => {
  act(() => root.unmount());
  mount.remove();
});

describe("VirtualEndoScreen", () => {
  it("起動コンテキストが無いと、何が起きたかと次の一手を出す（読み込みは呼ばない）", async () => {
    await render();
    expect(q("ve-screen")?.dataset.phase).toBe("error");
    expect(text("ve-error")).toContain("対象のシリーズが指定されていません");
    expect(text("ve-error")).toContain("開き直してください");
    expect(loadSpy).not.toHaveBeenCalled();
  });

  it("読み込み中の表示 → 失敗すると、その理由を出す", async () => {
    localStorage.setItem(VIRTUAL_ENDO_CTX_KEY, JSON.stringify({ study: { studyInstanceUid: "1.2" }, ts: 1 }));
    let resolve!: (v: unknown) => void;
    loadSpy.mockReturnValue(new Promise((r) => (resolve = r)));
    await render();
    expect(q("ve-screen")?.dataset.phase).toBe("loading");
    expect(text("ve-loading")).toContain("読み込み中");
    await act(async () => resolve({ ok: false, message: "ボリュームにできません" }));
    expect(text("ve-error")).toBe("ボリュームにできません");
  });

  describe("正常", () => {
    beforeEach(async () => {
      localStorage.setItem(VIRTUAL_ENDO_CTX_KEY, JSON.stringify({ study: { studyInstanceUid: "1.2" }, series: { seriesInstanceUid: "1.2.3" }, ts: 1 }));
      loadSpy.mockResolvedValue({ ok: true, value: loaded });
      await render();
    });

    it("断面 3 面と内視鏡パネルが出て、十字線はボリュームの中心。3D 表示は 1 つだけ作る", () => {
      expect(q("ve-screen")?.dataset.phase).toBe("ready");
      for (const a of ["axial", "coronal", "sagittal"]) expect(q(`ve-mpr-${a}`)).not.toBeNull();
      expect(q("ve-endo-pane")).not.toBeNull();
      expect(text("ve-series-title")).toBe("CHEST 1.0");
      expect(text("ve-position")).toBe("L 10.0  P 8.0  S 10.0 mm");
      expect(text("ve-slice-axial")).toBe("6 / 10"); // 中心 9.0 mm は 0, 2, …, 18 の間なので、近いスライス（10.0 mm＝6 枚目）に乗せる
      expect(createSpy).toHaveBeenCalledTimes(1);
      expect(fakeView.setAxesEnabled).toHaveBeenCalledWith(true);
    });

    it("ホイールで、その面の法線の向きにだけスライスが進む（端で止まる）", () => {
      const ax = q("ve-mpr-axial")!;
      act(() => void ax.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 100 })));
      expect(text("ve-position")).toBe("L 10.0  P 8.0  S 12.0 mm");
      expect(text("ve-slice-axial")).toBe("7 / 10");
      for (let i = 0; i < 20; i++) act(() => void ax.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 100 })));
      expect(text("ve-position")).toBe("L 10.0  P 8.0  S 18.0 mm");
      // 冠状のスライス（P）は変わっていない
      expect(text("ve-slice-coronal")).toBe("9 / 16");
    });

    it("Ctrl＋ホイールはズームで、スライスは進まない", () => {
      const ax = q("ve-mpr-axial")!;
      const before = Number(ax.dataset.scale);
      act(() => void ax.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: -200, ctrlKey: true })));
      expect(Number(q("ve-mpr-axial")!.dataset.scale)).toBeGreaterThan(before * 1.2);
      expect(text("ve-slice-axial")).toBe("6 / 10");
    });

    it("左ボタンで十字線が移り（面内だけ）、右ドラッグで W/L が変わる", () => {
      const ax = q("ve-mpr-axial")!;
      act(() => void ax.dispatchEvent(ptr("pointerdown", 0, 0, 0)));
      act(() => void ax.dispatchEvent(ptr("pointerup", 0, 0, 0)));
      const pos = text("ve-position");
      expect(pos).not.toBe("L 10.0  P 8.0  S 10.0 mm");
      expect(pos).toMatch(/S 10\.0 mm$/); // 軸位の面内の移動では、頭尾の位置は変わらない
      act(() => void ax.dispatchEvent(ptr("pointerdown", 10, 10, 2)));
      act(() => void ax.dispatchEvent(ptr("pointermove", 60, 30, 2)));
      act(() => void ax.dispatchEvent(ptr("pointerup", 60, 30, 2)));
      expect(text("ve-wl")).toBe("W 450 / L 60");
      expect(text("ve-position")).toBe(pos); // 右ドラッグでは十字線は動かない
    });

    it("表示をリセットすると、十字線・W/L が最初に戻る", () => {
      const ax = q("ve-mpr-axial")!;
      act(() => void ax.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 100 })));
      act(() => q("ve-reset-view")!.click());
      expect(text("ve-position")).toBe("L 10.0  P 8.0  S 10.0 mm");
      expect(text("ve-wl")).toBe("W 400 / L 40");
    });

    it("内視鏡パネルの最大化: ボタン・ヘッダのダブルクリックで切り替わり、断面は隠れる。3D 表示は作り直さない", () => {
      const slotOf = (a: string) => q(`ve-mpr-${a}`)!.parentElement!;
      expect(slotOf("axial").style.display).toBe("flex");
      act(() => q("ve-endo-maximize")!.click());
      expect(q("ve-endo-pane")!.dataset.maximized).toBe("1");
      for (const a of ["axial", "coronal", "sagittal"]) expect(slotOf(a).style.display).toBe("none");
      expect(q("ve-endo-pane")!.parentElement!.style.gridColumn).toBe("1 / 3");
      act(() => void q("ve-endo-header")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
      expect(q("ve-endo-pane")!.dataset.maximized).toBe("0");
      expect(slotOf("axial").style.display).toBe("flex");
      expect(createSpy).toHaveBeenCalledTimes(1);
      expect(fakeView.destroy).not.toHaveBeenCalled();
    });

    it("左右のパネルは畳めて、開閉を保存する（開き直しても同じ）", async () => {
      expect(q("ve-panel-left")!.dataset.open).toBe("1");
      act(() => q("ve-panel-left-toggle")!.click());
      expect(q("ve-panel-left")!.dataset.open).toBe("0");
      expect(q("ve-position")).toBeNull();
      expect(q("ve-panel-right")!.dataset.open).toBe("1");
      act(() => root.unmount());
      root = createRoot(mount);
      await render();
      expect(q("ve-panel-left")!.dataset.open).toBe("0");
      expect(q("ve-panel-right")!.dataset.open).toBe("1");
      act(() => q("ve-panel-left-toggle")!.click());
      expect(q("ve-panel-left")!.dataset.open).toBe("1");
    });

    it("メニュー［表示］から、右パネル・十字線・方位キューブを切り替えられる", () => {
      const pick = (id: string) => {
        act(() => q("ve-menu-view")!.click());
        act(() => q(id)!.click());
      };
      pick("ve-menu-right-panel");
      expect(q("ve-panel-right")!.dataset.open).toBe("0");
      expect(q("ve-cross-axial-coronal")).not.toBeNull();
      pick("ve-menu-crosshair");
      expect(q("ve-cross-axial-coronal")).toBeNull();
      pick("ve-menu-axes");
      expect(fakeView.setAxesEnabled).toHaveBeenLastCalledWith(false);
    });

    // 以下、経路。セルの大きさは jsdom では 0（全体表示は 1×1 px に縮む）なので、面の大きさを与えてから操作する。
    const sizeCells = async () => {
      for (const a of ["axial", "coronal", "sagittal"]) {
        const el = q(`ve-mpr-${a}`)!;
        Object.defineProperty(el, "clientWidth", { value: 400, configurable: true });
        Object.defineProperty(el, "clientHeight", { value: 320, configurable: true });
      }
      ros.forEach((f) => act(() => f()));
      await flush();
    };
    const dbl = (a: string, x: number, y: number) => act(() => void q(`ve-mpr-${a}`)!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })));
    const pts = (a: string) => [...mount.querySelectorAll<SVGElement>(`[data-testid="ve-path-point-${a}"]`)].map((c) => ({ x: Number(c.dataset.x), y: Number(c.dataset.y), near: c.dataset.near }));
    const count = () => Number(q("ve-path-count")!.dataset.n);

    it("経路が空のときは案内を出す。断面のダブルクリックで点が足され、2 点で内視鏡が始まる（既定のまま）", async () => {
      await sizeCells();
      expect(text("ve-path-empty")).toContain("ダブルクリック");
      expect(q("ve-endo-empty")).not.toBeNull();
      expect(q("ve-endo-controls")).toBeNull();
      dbl("axial", 100, 100);
      expect(count()).toBe(1);
      expect(ctrls).toHaveLength(0); // 1 点では始まらない
      const p0 = pts("axial")[0];
      expect(Math.hypot(p0.x - 100, p0.y - 100)).toBeLessThan(0.01); // 点は、ダブルクリックした位置
      dbl("axial", 300, 200);
      await flush();
      expect(count()).toBe(2);
      expect(ctrls).toHaveLength(1);
      expect(q("ve-endo-pane")!.dataset.active).toBe("1");
      expect(q("ve-endo-empty")).toBeNull();
      expect(q("ve-endo-controls")).not.toBeNull();
      expect(q("ve-endo-marker-axial")).not.toBeNull();
      // 内視鏡の印は始点（1 つ目の点）にある
      expect(Number(q("ve-endo-marker-axial")!.dataset.x)).toBeCloseTo(100, 1);
      expect(Number(q("ve-endo-pane")!.dataset.length)).toBeGreaterThan(5);
      // 内腔の境目は、経路の上の値から自動で決まり、3D 表示へ渡る
      expect(q("ve-endo-pane")!.dataset.lumen).toMatch(/^(air|contrast):-?\d+$/);
      expect(fakeView.setOpacityPoints).toHaveBeenCalled();
    });

    it("単発のクリックでは点を足さない。点の上のダブルクリックでも足さない（負例）", async () => {
      await sizeCells();
      const ax = q("ve-mpr-axial")!;
      act(() => void ax.dispatchEvent(ptr("pointerdown", 100, 100, 0)));
      act(() => void ax.dispatchEvent(ptr("pointerup", 100, 100, 0)));
      act(() => void ax.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 100, clientY: 100 })));
      expect(count()).toBe(0);
      dbl("axial", 100, 100);
      dbl("axial", 102, 101);
      expect(count()).toBe(1);
    });

    it("点の左ドラッグで点が動き（十字線は動かない）、1 回の操作として戻せる。右ダブルクリックで消える", async () => {
      await sizeCells();
      dbl("axial", 100, 100);
      dbl("axial", 300, 200);
      await flush();
      const cross = text("ve-position");
      const ax = q("ve-mpr-axial")!;
      act(() => void ax.dispatchEvent(ptr("pointerdown", 300, 200, 0)));
      act(() => void ax.dispatchEvent(ptr("pointermove", 320, 230, 0)));
      act(() => void ax.dispatchEvent(ptr("pointermove", 340, 250, 0)));
      act(() => void ax.dispatchEvent(ptr("pointerup", 340, 250, 0)));
      await flush();
      const moved = pts("axial")[1];
      expect(Math.hypot(moved.x - 340, moved.y - 250)).toBeLessThan(0.01);
      expect(text("ve-position")).toBe(cross);
      act(() => q("ve-path-undo")!.click());
      const back = pts("axial")[1];
      expect(Math.hypot(back.x - 300, back.y - 200)).toBeLessThan(0.01); // ドラッグは 1 回で戻る
      act(() => q("ve-path-redo")!.click());
      // 単発の右クリックでは消えない
      act(() => void ax.dispatchEvent(ptr("pointerdown", 340, 250, 2)));
      act(() => void ax.dispatchEvent(ptr("pointerup", 340, 250, 2)));
      expect(count()).toBe(2);
      act(() => void ax.dispatchEvent(ptr("pointerdown", 340, 250, 2)));
      await flush();
      expect(count()).toBe(1);
      expect(q("ve-endo-pane")!.dataset.active).toBe("0"); // 1 点に減ったので内視鏡は終わる
      expect(ctrls[ctrls.length - 1].destroyed).toBe(true);
    });

    it("経路の線の上のダブルクリックは、その区間に点を挟む", async () => {
      await sizeCells();
      dbl("axial", 100, 100);
      dbl("axial", 300, 100);
      await flush();
      dbl("axial", 200, 102);
      await flush();
      expect(count()).toBe(3);
      const xs = pts("axial").map((p) => Math.round(p.x));
      expect(xs).toEqual([100, 200, 300]); // 末尾ではなく、間に入る
    });

    it("操作バー: 終点へ・始点へ・スライダーで位置が変わり、断面が追従する。追従を切ると十字線は動かない", async () => {
      await sizeCells();
      dbl("axial", 100, 100);
      dbl("axial", 300, 200);
      await flush();
      const len = Number(q("ve-endo-pane")!.dataset.length);
      act(() => q("ve-endo-last")!.click());
      expect(Number(q("ve-endo-pane")!.dataset.arc)).toBeCloseTo(len, 1);
      expect(Number(q("ve-endo-marker-axial")!.dataset.x)).toBeCloseTo(300, 0);
      // 追従: 十字線が内視鏡の位置（2 つ目の点）にある
      expect(Number(q("ve-mpr-axial")!.dataset.crossX)).toBeCloseTo(300, 0);
      act(() => q("ve-follow-check")!.click());
      act(() => q("ve-endo-first")!.click());
      expect(Number(q("ve-endo-marker-axial")!.dataset.x)).toBeCloseTo(100, 0);
      expect(Number(q("ve-mpr-axial")!.dataset.crossX)).toBeCloseTo(300, 0); // 追従オフ
      act(() => q("ve-endo-play")!.click());
      expect(q("ve-endo-pane")!.dataset.playing).toBe("1");
    });

    it("点の一覧: 行を選ぶと 3 面がその点へ移り、✕ で消える。反転・クリア", async () => {
      await sizeCells();
      dbl("axial", 100, 100);
      dbl("axial", 300, 200);
      dbl("axial", 200, 300);
      await flush();
      act(() => q("ve-path-row-0")!.click());
      expect(q("ve-path-row-0")!.getAttribute("aria-selected")).toBe("true");
      expect(Number(q("ve-mpr-axial")!.dataset.crossX)).toBeCloseTo(100, 0);
      act(() => q("ve-path-reverse")!.click());
      expect(Math.round(pts("axial")[0].x)).toBe(200);
      act(() => q("ve-path-del-0")!.click());
      expect(count()).toBe(2);
      // ✕ のあとは選択なし → 「すべての点を消す」。確かめてから消える。
      expect(q("ve-path-clear")!.dataset.intent).toBe("all");
      act(() => q("ve-path-clear")!.click());
      expect(count()).toBe(2);
      act(() => q("ve-path-clear-ok")!.click());
      expect(count()).toBe(0);
      act(() => q("ve-path-undo")!.click());
      expect(count()).toBe(2);
    });

    describe("一覧の下の削除: 選択で消すものが変わる", () => {
      const rowPos = () => [...mount.querySelectorAll<HTMLElement>('[data-testid^="ve-path-row-"]')].map((r) => r.dataset.pos!);
      const rowClick = (i: number, mod: MouseEventInit = {}) => act(() => void q(`ve-path-row-${i}`)!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...mod })));
      const pathCount = () => Number(q("ve-paths-count")!.dataset.n);
      const put3 = async () => {
        await sizeCells();
        dbl("axial", 100, 100);
        dbl("axial", 300, 200);
        dbl("axial", 200, 300);
        await flush();
        return rowPos();
      };

      it("既定のまま（最後に置いた点が選択中）: その 1 点だけ消える", async () => {
        const before = await put3();
        expect(before).toHaveLength(3);
        expect(q("ve-path-clear")!.dataset.intent).toBe("some");
        expect(q("ve-path-clear")!.textContent).toContain("選択した点を削除（1）");
        act(() => q("ve-path-clear")!.click());
        expect(rowPos()).toEqual(before.slice(0, 2));
        expect(q("ve-path-clear-confirm")).toBeNull();
        expect(q("ve-paths-confirm")).toBeNull();
      });

      it("Ctrl で選んだ 2 点だけ消え、Undo 1 回で戻る。Shift は範囲", async () => {
        const before = await put3();
        rowClick(0);
        rowClick(2, { ctrlKey: true });
        expect([0, 1, 2].map((i) => q(`ve-path-row-${i}`)!.getAttribute("aria-selected"))).toEqual(["true", "false", "true"]);
        expect(q("ve-path-clear")!.textContent).toContain("（2）");
        act(() => q("ve-path-clear")!.click());
        expect(rowPos()).toEqual([before[1]]);
        act(() => q("ve-path-undo")!.click());
        expect(rowPos()).toEqual(before);
        rowClick(1);
        rowClick(2, { shiftKey: true });
        expect([0, 1, 2].map((i) => q(`ve-path-row-${i}`)!.getAttribute("aria-selected"))).toEqual(["false", "true", "true"]);
        act(() => q("ve-path-clear")!.click());
        expect(rowPos()).toEqual([before[0]]);
      });

      it("全部選ぶと経路ごと: 確かめて、取り消しは変えず、削除で経路の行が消える", async () => {
        const before = await put3();
        act(() => q("ve-paths-add")!.click());
        expect(pathCount()).toBe(2);
        act(() => q("ve-paths-row-0")!.click());
        act(() => q("ve-path-select-all")!.click());
        expect(q("ve-path-clear")!.dataset.intent).toBe("path");
        expect(q("ve-path-clear")!.textContent).toContain("経路を削除");
        act(() => q("ve-path-clear")!.click());
        expect(q("ve-paths-confirm")!.textContent).toContain("経路 1");
        expect(q("ve-paths-confirm")!.textContent).toContain("3 点");
        expect(document.activeElement).toBe(q("ve-paths-confirm-cancel"));
        expect(pathCount()).toBe(2);
        act(() => q("ve-paths-confirm-cancel")!.click());
        expect(q("ve-paths-confirm")).toBeNull();
        expect(pathCount()).toBe(2);
        expect(rowPos()).toEqual(before);
        act(() => q("ve-path-clear")!.click());
        act(() => q("ve-paths-confirm-ok")!.click());
        expect(pathCount()).toBe(1);
        expect(count()).toBe(0);
      });

      it("選択なしは全部の点: 確かめて、取り消しは変えず、OK で点だけ消えて経路は残り、Undo で戻る", async () => {
        const before = await put3();
        act(() => q("ve-paths-add")!.click());
        act(() => q("ve-paths-row-0")!.click());
        rowClick(2, { ctrlKey: true }); // 選択中の 1 点を外す → 選択なし
        expect(q("ve-path-clear")!.dataset.intent).toBe("all");
        expect(q("ve-path-clear")!.textContent).toContain("すべての点を消す");
        act(() => q("ve-path-clear")!.click());
        expect(q("ve-path-clear-confirm")!.textContent).toContain("3 点");
        expect(document.activeElement).toBe(q("ve-path-clear-cancel"));
        expect(rowPos()).toEqual(before);
        act(() => q("ve-path-clear-cancel")!.click());
        expect(q("ve-path-clear-confirm")).toBeNull();
        expect(rowPos()).toEqual(before);
        act(() => q("ve-path-clear")!.click());
        act(() => q("ve-path-clear-ok")!.click());
        expect(count()).toBe(0);
        expect(pathCount()).toBe(2);
        act(() => q("ve-path-undo")!.click());
        expect(rowPos()).toEqual(before);
      });

      it("確かめている間に別の経路を選ぶと、確認は取り下げる", async () => {
        await put3();
        act(() => q("ve-paths-add")!.click());
        act(() => q("ve-paths-row-0")!.click());
        act(() => q("ve-path-select-all")!.click());
        act(() => q("ve-path-clear")!.click());
        expect(q("ve-paths-confirm")).not.toBeNull();
        act(() => q("ve-paths-row-1")!.click());
        expect(q("ve-paths-confirm")).toBeNull();
        expect(pathCount()).toBe(2);
      });

      it("Delete キーは、全部選んでいても点だけ消す（経路の行は残る）", async () => {
        await put3();
        act(() => q("ve-paths-add")!.click());
        act(() => q("ve-paths-row-0")!.click());
        act(() => q("ve-path-select-all")!.click());
        act(() => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true })));
        expect(count()).toBe(0);
        expect(pathCount()).toBe(2);
        expect(q("ve-paths-confirm")).toBeNull();
        act(() => q("ve-path-undo")!.click());
        expect(count()).toBe(3);
      });
    });

    it("キー: Delete で選択中の点を消し、Ctrl+Z で戻る", async () => {
      await sizeCells();
      dbl("axial", 100, 100);
      dbl("axial", 300, 200);
      await flush();
      act(() => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true })));
      expect(count()).toBe(1); // 最後に足した点が選択中
      act(() => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true })));
      expect(count()).toBe(2);
    });

    it("十字線: 軸位では、冠状の面が横線・矢状の面が縦線", () => {
      expect(q("ve-cross-axial-coronal")!.getAttribute("y1")).toBe(q("ve-cross-axial-coronal")!.getAttribute("y2"));
      expect(q("ve-cross-axial-sagittal")!.getAttribute("x1")).toBe(q("ve-cross-axial-sagittal")!.getAttribute("x2"));
    });

    describe("複数の経路", () => {
      const rows = () => [...mount.querySelectorAll<HTMLElement>('[data-testid^="ve-paths-row-"]')];
      const click = (id: string) => act(() => void q(id)!.click());
      /** ほかの経路のクリックは、ダブルクリックでないと分かる（400 ms）まで待ってから効く。 */
      const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 450))));
      const others = (a: string) => [...mount.querySelectorAll<SVGElement>(`[data-testid="ve-path-other-${a}"]`)];
      const two = async () => {
        await sizeCells();
        dbl("axial", 100, 100);
        dbl("axial", 300, 200);
        await flush();
        click("ve-paths-add");
        dbl("axial", 120, 300);
        dbl("axial", 320, 320);
        await flush();
      };

      it("既定は経路 1 本。新しい経路を足すと、それが選択中になり、点はそちらへ入る。前の経路は細い線で残る", async () => {
        expect(rows()).toHaveLength(1);
        expect(text("ve-paths-name-0")).toBe("経路 1");
        await two();
        expect(rows().map((r) => [r.dataset.active, r.dataset.n])).toEqual([["0", "2"], ["1", "2"]]);
        expect(count()).toBe(2);
        expect(q("ve-path-axial")!.dataset.color).toBe(rows()[1].dataset.color);
        expect(rows()[0].dataset.color).not.toBe(rows()[1].dataset.color);
        expect(others("axial")).toHaveLength(1);
        expect(others("axial")[0].dataset.color).toBe(rows()[0].dataset.color);
        expect(q("ve-endo-pane")!.dataset.path).toBe(rows()[1].dataset.id);
      });

      it("行のクリック・断面のほかの経路のクリックで、選択中が替わる。位置（mm）は経路ごとに覚える", async () => {
        await two();
        click("ve-endo-last");
        const end2 = Number(q("ve-endo-pane")!.dataset.arc);
        expect(end2).toBeGreaterThan(5);
        click("ve-paths-row-0");
        await flush();
        expect(rows()[0].dataset.active).toBe("1");
        expect(Number(q("ve-endo-pane")!.dataset.arc)).toBe(0);
        expect(Number(q("ve-endo-marker-axial")!.dataset.x)).toBeCloseTo(100, 1);
        // 断面で、経路 2 の点をクリック → 経路 2 が選択中（十字線は動かない）
        const cross = text("ve-position");
        const ax = q("ve-mpr-axial")!;
        act(() => void ax.dispatchEvent(ptr("pointerdown", 120, 300, 0)));
        act(() => void ax.dispatchEvent(ptr("pointerup", 120, 300, 0)));
        await flush();
        expect(rows()[0].dataset.active).toBe("1"); // ダブルクリックでないと分かるまでは替えない
        await settle();
        expect(rows()[1].dataset.active).toBe("1");
        expect(text("ve-position")).toBe(cross);
        expect(Number(q("ve-endo-pane")!.dataset.arc)).toBeCloseTo(end2, 1);
      });

      it("ほかの経路の点の上のダブルクリックは、選択中を替えずに、選択中の経路へ点を足す（分岐の起点を重ねて置ける）", async () => {
        await two();
        const ax = q("ve-mpr-axial")!;
        for (let i = 0; i < 2; i++) {
          act(() => void ax.dispatchEvent(ptr("pointerdown", 300, 200, 0)));
          act(() => void ax.dispatchEvent(ptr("pointerup", 300, 200, 0)));
        }
        dbl("axial", 300, 200);
        await settle();
        expect(rows().map((r) => [r.dataset.active, r.dataset.n])).toEqual([["0", "2"], ["1", "3"]]);
      });

      it("表示のチェックを外すと断面から消え、つかめない（負例）。選択中でも内視鏡は続く。点を足すと表示に戻る", async () => {
        await two();
        click("ve-paths-visible-0");
        expect(others("axial")).toHaveLength(0);
        const ax = q("ve-mpr-axial")!;
        act(() => void ax.dispatchEvent(ptr("pointerdown", 100, 100, 0)));
        act(() => void ax.dispatchEvent(ptr("pointerup", 100, 100, 0)));
        await settle();
        expect(rows()[1].dataset.active).toBe("1"); // 非表示の経路 1 は、クリックしても選択中にならない
        click("ve-paths-visible-1");
        expect(q("ve-path-axial")).toBeNull();
        expect(q("ve-endo-pane")!.dataset.active).toBe("1");
        dbl("axial", 200, 150);
        await flush();
        expect(rows()[1].dataset.visible).toBe("1");
        expect(count()).toBe(3);
        expect(q("ve-path-axial")).not.toBeNull();
      });

      it("点のある経路の削除は確かめる（取り消しで残る）。点の無い経路はすぐ消える。最後の 1 本を消すと空の経路 1 が残る", async () => {
        await two();
        click("ve-paths-del-1");
        expect(text("ve-paths-confirm")).toContain("経路 2");
        expect(text("ve-paths-confirm")).toContain("2 点");
        expect(document.activeElement).toBe(q("ve-paths-confirm-cancel"));
        click("ve-paths-confirm-cancel");
        expect(rows()).toHaveLength(2);
        click("ve-paths-del-1");
        click("ve-paths-confirm-ok");
        await flush();
        expect(rows()).toHaveLength(1);
        expect(rows()[0].dataset.active).toBe("1");
        click("ve-paths-add");
        click("ve-paths-del-1"); // 点が無い → 確認なし
        expect(q("ve-paths-confirm")).toBeNull();
        expect(rows()).toHaveLength(1);
        click("ve-paths-del-0");
        click("ve-paths-confirm-ok");
        await flush();
        expect(rows().map((r) => [r.dataset.n, text("ve-paths-name-0")])).toEqual([["0", "経路 1"]]);
        expect(q("ve-endo-pane")!.dataset.active).toBe("0");
      });

      it("名前を変える・複製する。Undo は経路ごと", async () => {
        await two();
        click("ve-paths-rename-0");
        const input = q("ve-paths-name-input-0") as HTMLInputElement;
        act(() => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "気管");
          input.dispatchEvent(new Event("input", { bubbles: true }));
        });
        act(() => void input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
        expect(text("ve-paths-name-0")).toBe("気管");
        click("ve-paths-dup-0");
        await flush();
        expect(rows()).toHaveLength(3);
        expect(rows()[2].dataset.active).toBe("1");
        expect(rows()[2].dataset.n).toBe("2");
        // 経路 2 で 1 回戻す → 経路 2 だけ 1 点になる
        click("ve-paths-row-1");
        click("ve-path-undo");
        await flush();
        expect(rows().map((r) => r.dataset.n)).toEqual(["2", "1", "2"]);
      });
    });

    it("壁の色: 既定はグレー（色を付けない）。色を選ぶと 3D 表示へ LUT が渡り、次に開いたときも同じ", async () => {
      await sizeCells();
      dbl("axial", 100, 100);
      dbl("axial", 300, 200);
      await flush();
      expect(q("ve-endo-pane")!.dataset.wall).toBe("gray");
      expect(fakeView.setColorLut).toHaveBeenLastCalledWith(null);
      const sel = q("ve-wall-color") as HTMLSelectElement;
      act(() => {
        sel.value = "mucosa";
        sel.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await flush();
      expect(q("ve-endo-pane")!.dataset.wall).toBe("#f0a59a");
      const lut = fakeView.setColorLut.mock.lastCall![0] as { r: number[]; g: number[]; b: number[] };
      expect([lut.r[255], lut.g[255], lut.b[255]]).toEqual([0xf0, 0xa5, 0x9a]);
      expect([lut.r[0], lut.g[0], lut.b[0]]).toEqual([0, 0, 0]);
      expect(localStorage.getItem("graphy-virtualendo-wall-color")).toBe("#f0a59a");
    });

    describe("動画", () => {
      const click = (id: string) => act(async () => void q(id)!.click());
      const open = async () => {
        await sizeCells();
        dbl("axial", 100, 100);
        dbl("axial", 300, 200);
        await flush();
        await click("ve-movie-open");
      };
      /** 撮影は 1 コマごとに画面へ制御を返すので、結果が出るまで待つ。 */
      const done = () =>
        act(async () => {
          for (let i = 0; i < 400 && !q("ve-movie-dialog")!.dataset.result; i++) await new Promise((r) => setTimeout(r, 5));
        });
      const setNum = (id: string, v: number) =>
        act(() => {
          const el = q(id) as HTMLInputElement;
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, String(v));
          el.dispatchEvent(new Event("input", { bubbles: true }));
        });

      it("経路が無い間は押せない", () => {
        expect((q("ve-movie-open") as HTMLButtonElement).disabled).toBe(true);
      });

      it("始点から終点までを指定のコマ数で撮り、MP4 を保存して、元の位置へ戻す", async () => {
        await open();
        ctrls[0].arc = 3;
        setNum("ve-movie-seconds", 2);
        setNum("ve-movie-fps", 5);
        expect(q("ve-movie-frames")!.dataset.n).toBe("10");
        const seen: number[] = [];
        fakeView.captureFrame.mockImplementation(async () => (seen.push(ctrls[0].arc), Uint8Array.of(1, 2, 3)));
        encodeSpy.mockResolvedValue(Uint8Array.of(9, 9, 9, 9));
        await click("ve-movie-start");
        await done();
        expect(q("ve-movie-dialog")!.dataset.result).toBe("ok");
        expect(seen).toHaveLength(10);
        expect(seen[0]).toBe(0);
        expect(seen[9]).toBeCloseTo(ctrls[0].length, 6);
        expect(seen.every((a, i) => i === 0 || a > seen[i - 1])).toBe(true);
        expect(encodeSpy.mock.calls[0][1]).toBe(5);
        expect(savedFiles).toEqual([{ name: "virtual-endoscopy.mp4", n: 4 }]);
        expect(ctrls[0].arc).toBe(3);
      });

      it("ffmpeg が無い（422）ときは案内を出し、PNG の ZIP を保存できる。MP4 は保存しない", async () => {
        await open();
        setNum("ve-movie-seconds", 2);
        setNum("ve-movie-fps", 5);
        encodeSpy.mockRejectedValue(Object.assign(new Error("no ffmpeg"), { status: 422 }));
        await click("ve-movie-start");
        await done();
        expect(q("ve-movie-dialog")!.dataset.result).toBe("needs-ffmpeg");
        expect(text("ve-movie-message")).toContain("ffmpeg");
        expect(savedFiles).toEqual([]);
        await click("ve-movie-save-zip");
        expect(savedFiles.map((f) => f.name)).toEqual(["virtual-endoscopy-frames.zip"]);
      });

      it("中止すると何も保存しない", async () => {
        await open();
        setNum("ve-movie-seconds", 2);
        setNum("ve-movie-fps", 5);
        let n = 0;
        fakeView.captureFrame.mockImplementation(async () => {
          if (++n === 3) q("ve-movie-cancel")!.click();
          return Uint8Array.of(1);
        });
        await click("ve-movie-start");
        await done();
        expect(q("ve-movie-dialog")!.dataset.result).toBe("canceled");
        expect(encodeSpy).not.toHaveBeenCalled();
        expect(savedFiles).toEqual([]);
      });
    });
  });
  describe("経路の保存・ファイル・マスク", { timeout: 20000 }, () => {
    const CTX = JSON.stringify({ study: { studyInstanceUid: "1.2" }, series: { seriesInstanceUid: "1.2.3" }, ts: 1 });
    const open = async () => {
      localStorage.setItem(VIRTUAL_ENDO_CTX_KEY, CTX);
      loadSpy.mockResolvedValue({ ok: true, value: loaded });
      await render();
      await flush();
    };
    const wait = (ms: number) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
    const rows = () => [...mount.querySelectorAll<HTMLElement>('[data-testid^="ve-paths-row-"]')];
    const dbl = (x: number, y: number) => act(() => void q("ve-mpr-axial")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })));
    const saveStatus = () => q("ve-paths-save")?.dataset.status;
    const doc = (paths: object[], patch: object = {}) => JSON.stringify({ kind: "graphy-virtual-endo-paths", schema: 1, seriesUid: "1.2.3", frameOfReferenceUid: "1.2.9", updatedAt: "", paths, ...patch });
    const TWO = [
      { name: "気管", color: "#35c8e8", visible: true, points: [[1, 2, 4], [5, 6, 8], [9, 3, 12]] },
      { name: "", color: "#e86bd0", visible: false, points: [[2, 2, 2], [4, 4, 4]] },
    ];
    const pick = async (content: string, size = content.length) => {
      const input = q("ve-paths-file") as HTMLInputElement;
      Object.defineProperty(input, "files", { configurable: true, value: [{ size, text: async () => content }] });
      await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
      await flush();
    };

    it("3D ビューアの中心線から開くと、保存してある経路を読んだあとに、その点列が新しい経路として足される（1 回だけ）。開いたまま渡されても足される", async () => {
      Object.assign(server, { json: doc(TWO), version: 7 });
      const withPath = (name: string, points: number[][], ts: number) => JSON.stringify({ study: { studyInstanceUid: "1.2" }, series: { seriesInstanceUid: "1.2.3" }, ts, importPath: { name, points } });
      localStorage.setItem(VIRTUAL_ENDO_CTX_KEY, withPath("気管の中心線", [[1, 1, 1], [5, 5, 5], [9, 9, 9], [12, 9, 9]], 1));
      loadSpy.mockResolvedValue({ ok: true, value: loaded });
      await render();
      await flush();
      await flush();
      // 保存してあった 2 本は残り、3 本目として足されて選択中になる
      expect(rows().map((r) => [r.dataset.n, r.dataset.active])).toEqual([["3", "0"], ["2", "0"], ["4", "1"]]);
      expect(text("ve-paths-name-2")).toBe("気管の中心線");
      expect(text("ve-paths-notice")).toContain("3D ビューアの中心線「気管の中心線」を、経路として足しました（4 点）");
      expect(JSON.parse(localStorage.getItem(VIRTUAL_ENDO_CTX_KEY)!).importPath).toBeUndefined(); // 読み直しても 2 回は足されない
      // 窓を開いたまま、同じシリーズの別の中心線が渡される
      const next = withPath("左主気管支", [[0, 0, 0], [3, 3, 3]], 2);
      localStorage.setItem(VIRTUAL_ENDO_CTX_KEY, next);
      await act(async () => void window.dispatchEvent(new StorageEvent("storage", { key: VIRTUAL_ENDO_CTX_KEY, newValue: next })));
      await flush();
      expect(rows().map((r) => r.dataset.n)).toEqual(["3", "2", "4", "2"]);
      expect(text("ve-paths-name-3")).toBe("左主気管支");
      // 負例: 関係のないキーの変更では足されない
      await act(async () => void window.dispatchEvent(new StorageEvent("storage", { key: "other", newValue: "x" })));
      expect(rows()).toHaveLength(4);
    });

    it("開くと、保存してある経路の一式（名前・色・表示・点）が戻る。読んだだけでは保存し直さない", async () => {
      Object.assign(server, { json: doc(TWO), version: 7 });
      await open();
      expect(rows().map((r) => [r.dataset.color, r.dataset.visible, r.dataset.n, r.dataset.active])).toEqual([["#35c8e8", "1", "3", "1"], ["#e86bd0", "0", "2", "0"]]);
      expect(text("ve-paths-name-0")).toBe("気管");
      expect(saveStatus()).toBe("saved");
      await wait(1200);
      expect(server.puts).toHaveLength(0);
    });

    it("既定のまま: 何もしなければ保存しない。点を足すと 1 秒後に 1 回保存し、次の編集は読んだ版を添えて保存する", async () => {
      await open();
      expect(saveStatus()).toBe("idle");
      await wait(1200);
      expect(server.puts).toHaveLength(0);
      dbl(100, 100);
      dbl(200, 150);
      await wait(400);
      expect(server.puts).toHaveLength(0); // 編集が止まって 1 秒たつまでは送らない
      await wait(900);
      expect(server.puts).toHaveLength(1);
      expect(server.puts[0]).toMatchObject({ pathCount: 1, version: null });
      const saved = JSON.parse(server.puts[0].json);
      expect(saved).toMatchObject({ kind: "graphy-virtual-endo-paths", seriesUid: "1.2.3", frameOfReferenceUid: "1.2.9" });
      expect(saved.paths[0].points).toHaveLength(2);
      expect(saveStatus()).toBe("saved");
      act(() => q("ve-paths-add")!.click());
      await wait(1200);
      expect(server.puts).toHaveLength(2);
      expect(server.puts[1]).toMatchObject({ pathCount: 2, version: 1 });
    });

    it("別の窓が先に保存していたら、保存せずに知らせる。編集を続けても上書きしない。「上書き」「読み直す」を選べる", async () => {
      await open();
      dbl(100, 100);
      await wait(1200);
      expect(server.version).toBe(1);
      Object.assign(server, { json: doc(TWO), version: 5 }); // 別の窓の保存
      dbl(200, 150);
      await wait(1200);
      expect(saveStatus()).toBe("conflict");
      expect(text("ve-paths-save")).toContain("別のウィンドウ");
      expect(server.json).toBe(doc(TWO));
      const n = server.puts.length;
      dbl(250, 180);
      await wait(1200);
      expect(server.puts).toHaveLength(n); // 負例: 食い違いのあいだは送らない
      // 読み直す → 保存済みの内容に置き換わる
      act(() => q("ve-paths-save-reload")!.click());
      await wait(50);
      expect(rows().map((r) => r.dataset.n)).toEqual(["3", "2"]);
      expect(saveStatus()).toBe("saved");
      // もう一度食い違わせて、上書き → この窓の内容が保存される
      Object.assign(server, { version: 9 });
      dbl(250, 180);
      await wait(1200);
      expect(saveStatus()).toBe("conflict");
      act(() => q("ve-paths-save-overwrite")!.click());
      await wait(50);
      expect(saveStatus()).toBe("saved");
      expect(server.version).toBe(10);
      expect(JSON.parse(server.json!).paths[0].points).toHaveLength(4);
    });

    it("保存してある内容が読めないときは、空の経路で黙って上書きしない（負例）", async () => {
      Object.assign(server, { json: '{"something":"else"}', version: 3 });
      await open();
      expect(saveStatus()).toBe("unreadable");
      dbl(100, 100);
      await wait(1200);
      expect(server.puts).toHaveLength(0);
      expect(server.json).toBe('{"something":"else"}');
      act(() => q("ve-paths-save-overwrite")!.click());
      await wait(50);
      expect(saveStatus()).toBe("saved");
      expect(server.version).toBe(4);
    });

    it("保存に失敗したら理由を出し、再試行で保存できる", async () => {
      await open();
      server.failNext = 500;
      dbl(100, 100);
      await wait(1200);
      expect(saveStatus()).toBe("error");
      expect(text("ve-paths-save")).toContain("backend down");
      server.failNext = 0;
      act(() => q("ve-paths-save-retry")!.click());
      await wait(50);
      expect(saveStatus()).toBe("saved");
      expect(server.version).toBe(1);
    });

    it("web モードでは保存しない（保存先に触らない）と表示する", async () => {
      status = { mode: "web" } as AppStatus;
      await open();
      expect(saveStatus()).toBe("off");
      dbl(100, 100);
      await wait(1200);
      expect(server.gets).toBe(0);
      expect(server.puts).toHaveLength(0);
    });

    it("書き出したファイルを読み込むと、経路が足される（往復）。別のシリーズ・座標系・壊れたファイルは、理由を出して読み込まない", async () => {
      await open();
      expect((q("ve-paths-export") as HTMLButtonElement).disabled).toBe(true);
      dbl(100, 100);
      dbl(200, 150);
      act(() => q("ve-paths-export")!.click());
      await flush();
      expect(savedFiles.map((f) => f.name)).toEqual(["virtual-endoscopy-paths.json"]);
      expect(q("ve-paths-notice")?.dataset.ok).toBe("1");
      const content = new TextDecoder().decode(savedBytes[0]);
      const before = rows()[0].dataset.n;
      await pick(content);
      expect(rows().map((r) => r.dataset.n)).toEqual([before, before]);
      expect(rows()[1].dataset.active).toBe("1");
      expect(text("ve-paths-notice")).toContain("1 本");
      // 負例: どれも経路は増えない
      for (const [bad, word] of [
        [doc(TWO, { seriesUid: "1.2.999" }), "別のシリーズ"],
        [doc(TWO, { frameOfReferenceUid: "9.9" }), "座標系"],
        [doc(TWO, { schema: 2 }), "別の版"],
        ["{broken", "読めませんでした"],
        [doc([{ ...TWO[0], points: [] }]), "点のある経路がありません"],
      ] as const) {
        await pick(bad);
        expect(q("ve-paths-notice")?.dataset.ok).toBe("0");
        expect(text("ve-paths-notice")).toContain(word);
        expect(rows()).toHaveLength(2);
      }
      act(() => q("ve-paths-notice-close")!.click());
      expect(q("ve-paths-notice")).toBeNull();
    });

    it("マスクから: 候補が無ければ次の一手を出す。SEG の管を選ぶと、中心線が新しい経路として足される。重ならないマスクは断る", async () => {
      await open();
      act(() => q("ve-paths-mask")!.click());
      await wait(20);
      expect(q("ve-mask-dialog")?.dataset.state).toBe("empty");
      expect(text("ve-mask-empty")).toContain("2D ビューア");
      act(() => q("ve-mask-close")!.click());
      expect(q("ve-mask-dialog")).toBeNull();

      // 管: 全スライスで (col 8..12, row 6..10) の 5×5（中心 x=10, y=8）
      const plane = new Uint8Array(16 * 20);
      for (let r = 6; r <= 10; r++) for (let c = 8; c <= 12; c++) plane[r * 20 + c] = 1;
      const mask = btoa(String.fromCharCode(...plane));
      const seg = { number: 2, label: "Trachea", color: [255, 0, 0], description: null, frames: [] };
      Object.assign(segApi, {
        series: [{ seriesInstanceUid: "1.2.50", modality: "SEG" }, { seriesInstanceUid: "1.2.3", modality: "CT" }],
        head: { rows: 16, columns: 20, segments: [seg] },
        frames: { rows: 16, columns: 20, segments: [{ ...seg, frames: Array.from({ length: 10 }, (_, k) => ({ referencedSopInstanceUid: null, imagePositionPatient: [0, 0, 2 * k], mask })) }] },
      });
      dbl(100, 100); // 今の経路（変わらないこと）
      act(() => q("ve-paths-mask")!.click());
      await wait(20);
      expect(q("ve-mask-row-0")?.dataset.origin).toBe("seg");
      expect(text("ve-mask-row-0")).toContain("Trachea");
      act(() => q("ve-mask-row-0")!.click());
      await wait(200);
      expect(q("ve-mask-message")?.dataset.kind).toBe("added");
      expect(rows().map((r) => r.dataset.active)).toEqual(["0", "1"]);
      expect(rows()[0].dataset.n).toBe("1");
      expect(text("ve-paths-name-1")).toBe("Trachea");
      const pts = [...mount.querySelectorAll<HTMLElement>('[data-testid^="ve-path-row-"]')].map((r) => r.dataset.pos!.split(",").map(Number));
      expect(pts.length).toBeGreaterThanOrEqual(2);
      for (const p of pts) {
        expect(Math.abs(p[0] - 10)).toBeLessThan(1.01);
        expect(Math.abs(p[1] - 8)).toBeLessThan(1.01);
      }
      expect(Math.abs(pts[0][2] - pts[pts.length - 1][2])).toBeGreaterThan(10);

      // 負例: 画素数の違うマスク（別のシリーズのもの）
      Object.assign(segApi, { frames: { rows: 8, columns: 8, segments: [{ ...seg, frames: [] }] } });
      act(() => q("ve-mask-row-0")!.click());
      await wait(100);
      expect(q("ve-mask-message")?.dataset.kind).toBe("mismatch");
      expect(rows()).toHaveLength(2);
    });
  });
  describe("描き方（ボリューム／表面）", { timeout: 20000 }, () => {
    const wait = (ms: number) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
    const dbl = (x: number, y: number) => act(() => void q("ve-mpr-axial")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })));
    const pane = () => q("ve-endo-pane")!.dataset;
    const choose = (id: string, value: string) =>
      act(() => {
        const el = q(id) as HTMLSelectElement | HTMLInputElement;
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, value);
        el.dispatchEvent(new Event(el.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
      });
    beforeEach(async () => {
      localStorage.setItem(VIRTUAL_ENDO_CTX_KEY, JSON.stringify({ study: { studyInstanceUid: "1.2" }, series: { seriesInstanceUid: "1.2.3" }, ts: 1 }));
      loadSpy.mockResolvedValue({ ok: true, value: loaded });
      await render();
      await flush();
      // jsdom ではセルの大きさが 0 なので、面の大きさを与える（2 点が別の位置になるように）
      for (const a of ["axial", "coronal", "sagittal"]) {
        const el = q(`ve-mpr-${a}`)!;
        Object.defineProperty(el, "clientWidth", { value: 400, configurable: true });
        Object.defineProperty(el, "clientHeight", { value: 320, configurable: true });
      }
      ros.forEach((f) => act(() => f()));
      await flush();
    });

    it("既定はボリューム（面は作らない）。経路が無いあいだは、表面を選んでも作らない", async () => {
      expect(pane().display).toBe("vr");
      expect(q("ve-surface-opacity")).toBeNull(); // 不透明度の欄は、表面のときだけ
      choose("ve-display", "surface");
      expect((q("ve-surface-opacity") as HTMLInputElement).value).toBe("100");
      await wait(600);
      expect(surfaceJobs).toHaveLength(0);
      expect(pane().surface).toBe("off");
    });

    it("覚えた不透明度は、次に開いたときに戻る（範囲外の値は 100%）", async () => {
      act(() => root.unmount());
      localStorage.setItem("graphy-virtualendo-surface-opacity", "45");
      root = createRoot(mount);
      await render();
      await flush();
      choose("ve-display", "surface");
      expect((q("ve-surface-opacity") as HTMLInputElement).value).toBe("45");
      act(() => root.unmount());
      localStorage.setItem("graphy-virtualendo-surface-opacity", "3");
      root = createRoot(mount);
      await render();
      await flush();
      choose("ve-display", "surface");
      expect((q("ve-surface-opacity") as HTMLInputElement).value).toBe("100");
    });

    it("表面を選ぶと、経路のまわりの等値面を壁の境目の値で作り、できたらボリュームを隠して面を出す。戻すと面を外す", async () => {
      dbl(100, 100);
      dbl(200, 150);
      await flush();
      choose("ve-display", "surface");
      await flush();
      expect(pane().surface).toBe("building");
      expect(text("ve-endo-surface-status")).toContain("表面を作っています");
      expect(fakeView.setMode).not.toHaveBeenCalledWith("SURFACE"); // できるまでは、ボリュームのまま
      await wait(500);
      expect(surfaceJobs).toHaveLength(1);
      expect(surfaceJobs[0].threshold).toBe(Number((q("ve-lumen-threshold") as HTMLInputElement).value));
      await act(async () => surfaceJobs[0].resolve({ points: new Float32Array(9), tris: new Uint32Array([0, 1, 2]), closed: false, areaMm2: 1 }));
      expect(pane().surface).toBe("ready");
      expect(pane().triangles).toBe("1");
      expect(sceneActors).toHaveLength(1);
      expect(fakeView.setMode).toHaveBeenLastCalledWith("SURFACE");
      expect(q("ve-endo-surface-status")).toBeNull();
      // 壁の色は、面にも付く
      choose("ve-wall-color", "mucosa");
      await flush();
      expect(surfaceColors[surfaceColors.length - 1]).not.toBe("#d9d9d9");
      // 不透明度: 既定は 100%（不透明）。下げると面に当たり、覚える
      expect(surfaceOpacities[surfaceOpacities.length - 1]).toBe(1);
      choose("ve-surface-opacity", "30");
      await flush();
      expect(surfaceOpacities[surfaceOpacities.length - 1]).toBeCloseTo(0.3, 9);
      expect(q("ve-endo-pane")!.getAttribute("data-surface-opacity")).toBe("0.30");
      expect(localStorage.getItem("graphy-virtualendo-surface-opacity")).toBe("30");
      // 境目の値を変えると作り直す（前の面は、次ができるまで出したまま）
      choose("ve-lumen-threshold", "-300");
      await wait(500);
      expect(surfaceJobs).toHaveLength(2);
      expect(surfaceJobs[1].threshold).toBe(-300);
      expect(sceneActors).toHaveLength(1);
      await act(async () => surfaceJobs[1].resolve({ points: new Float32Array(18), tris: new Uint32Array([0, 1, 2, 3, 4, 5]), closed: false, areaMm2: 2 }));
      expect(pane().triangles).toBe("2");
      expect(surfaceOpacities[surfaceOpacities.length - 1]).toBeCloseTo(0.3, 9); // 作り直した面にも当たる
      expect(sceneActors).toHaveLength(1);
      // ボリュームへ戻す
      choose("ve-display", "vr");
      await flush();
      expect(pane().surface).toBe("off");
      expect(sceneActors).toHaveLength(0);
      expect(fakeView.setMode).toHaveBeenLastCalledWith("VR");
      expect(fakeView.setOpacityPoints).toHaveBeenLastCalledWith(expect.any(Array)); // 内腔の見せ方を付け直す
    });

    it("面を作れないときは、理由と次の一手を出して、ボリュームのまま表示する（負例）", async () => {
      dbl(100, 100);
      dbl(200, 150);
      await flush();
      choose("ve-display", "surface");
      await wait(500);
      await act(async () => surfaceJobs[0].resolve(null));
      expect(pane().surface).toBe("error:none");
      expect(text("ve-endo-surface-status")).toContain("壁の境目の値を確かめてください");
      expect(sceneActors).toHaveLength(0);
      expect(fakeView.setMode).not.toHaveBeenCalledWith("SURFACE");
      const { SurfaceTooManyError } = await import("../viewer/thresholdSurface");
      choose("ve-lumen-threshold", "-200");
      await wait(500);
      await act(async () => surfaceJobs[1].reject(new SurfaceTooManyError(9_000_000)));
      expect(pane().surface).toBe("error:tooMany");
      expect(text("ve-endo-surface-status")).toContain("三角形が多すぎる");
      // 作っている途中で値を変えたら、前の計算は止める
      choose("ve-lumen-threshold", "-250");
      await wait(500);
      choose("ve-lumen-threshold", "-260");
      await wait(500);
      expect(surfaceJobs[2].aborted).toBe(true);
      expect(surfaceJobs[3].aborted).toBe(false);
    });
  });
  describe("外部 AI クライアントからの内視鏡の読み取りと操作", () => {
    const dbl = (x: number, y: number) => act(() => void q("ve-mpr-axial")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })));
    const send = (kind: string, params?: unknown) => {
      const reqId = `r${viewerCmd.results.length}`;
      act(() => viewerCmd.cb!({ reqId, kind, params }));
      const got = viewerCmd.results[viewerCmd.results.length - 1];
      expect(got.reqId).toBe(reqId);
      return got.r as { ok: boolean; error?: string; data?: Record<string, unknown> };
    };
    beforeEach(async () => {
      localStorage.setItem(VIRTUAL_ENDO_CTX_KEY, JSON.stringify({ study: { studyInstanceUid: "1.2" }, series: { seriesInstanceUid: "1.2.3" }, ts: 1 }));
      loadSpy.mockResolvedValue({ ok: true, value: loaded });
      await render();
      await flush();
      for (const a of ["axial", "coronal", "sagittal"]) {
        const el = q(`ve-mpr-${a}`)!;
        Object.defineProperty(el, "clientWidth", { value: 400, configurable: true });
        Object.defineProperty(el, "clientHeight", { value: 320, configurable: true });
      }
      ros.forEach((f) => act(() => f()));
      await flush();
    });

    it("経路が無いあいだは active: false。操作は no-endoscopy。内視鏡でない命令は受けない（負例）", () => {
      expect(send("getEndoState")).toEqual({ ok: true, data: { active: false } });
      expect(send("setEndoView", { arcMm: 3 })).toEqual({ ok: false, error: "no-endoscopy" });
      for (const k of ["get3dState", "cut3d", "action", "captureView"]) expect(send(k)).toEqual({ ok: false, error: "bad-command" });
    });

    it("経路を引くと、状態が画面と同じ値で返る。位置を変えると画面も動き、適用前の値が返る", async () => {
      dbl(100, 100);
      dbl(300, 200);
      await flush();
      const st = send("getEndoState");
      const pane = q("ve-endo-pane")!.dataset;
      expect(st.ok).toBe(true);
      expect(st.data).toMatchObject({ active: true, arcMm: 0, playing: false, mprPanel: true });
      expect(st.data!.lengthMm as number).toBeCloseTo(Number(pane.length), 1);
      expect((st.data!.position as number[]).length).toBe(3);
      const r = send("setEndoView", { arcMm: 4 });
      expect(r).toMatchObject({ ok: true, data: { arcMm: 4, previousArcMm: 0 } });
      await flush();
      expect(Number(q("ve-endo-pane")!.dataset.arc)).toBeCloseTo(4, 2);
      expect(send("getEndoState").data).toMatchObject({ arcMm: 4 });
      expect(send("setEndoView", {})).toEqual({ ok: false, error: "missing-param:arcMm" });
      expect(send("setEndoView", { arcMm: "x" })).toEqual({ ok: false, error: "bad-param:arcMm" });
      // 内視鏡パネルを最大化している間は、断面は出ていない
      act(() => q("ve-endo-maximize")!.click());
      expect(send("getEndoState").data).toMatchObject({ mprPanel: false });
    });
  });
});
