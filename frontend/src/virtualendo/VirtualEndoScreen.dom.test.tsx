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
vi.mock("./loadVolume", () => ({ loadVirtualEndoVolume: (...a: unknown[]) => loadSpy(...a), dataRange: () => [-1000, 3000] as [number, number] }));
const fakeView = { setRotateMode: vi.fn(), setAxesEnabled: vi.fn(), resize: vi.fn(), destroy: vi.fn(), snapOrientation: vi.fn(), getCinematic: vi.fn(() => ({ enabled: false })), setCinematic: vi.fn(), setOpacityPoints: vi.fn(), setWindowLevel: vi.fn(), getSceneParts: vi.fn(() => ({ renderer: {}, render: () => undefined })) };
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
      setArcMm: (mm: number) => { me.arc = Math.min(me.length, Math.max(0, mm)); look = null; emit(); },
      setLookDirection: (d: number[]) => { look = d; emit(); },
      getPose: () => { const f = cl.frameAt(me.arc, "ROTATION_MINIMIZING"); return { position: f.position, forward: look ?? f.tangent, up: f.normal, fovDeg: me.fov, arcMm: me.arc, lengthMm: me.length }; },
      setFovDeg: (f: number) => { me.fov = f; },
      setSpeedPct: () => undefined,
      jumpStart: () => { me.arc = 0; emit(); },
      jumpEnd: () => { me.arc = me.length; emit(); },
      togglePlay: () => { me.playing = !me.playing; emit(); },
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

const status = { mode: "standalone" } as AppStatus;
const loaded = { volumeId: "v1", vol, series: { seriesInstanceUid: "1.2.3" }, title: "CHEST 1.0", scheme: "biped", wl: { center: 40, width: 400 }, tiltDeg: null };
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
      expect(text("ve-position")).toBe("L 9.5  P 7.5  S 9.0 mm");
      expect(text("ve-slice-axial")).toBe("6 / 10"); // 9.0 mm は 0, 2, …, 18 の中央（四捨五入で 6 枚目）
      expect(createSpy).toHaveBeenCalledTimes(1);
      expect(fakeView.setAxesEnabled).toHaveBeenCalledWith(true);
    });

    it("ホイールで、その面の法線の向きにだけスライスが進む（端で止まる）", () => {
      const ax = q("ve-mpr-axial")!;
      act(() => void ax.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 100 })));
      expect(text("ve-position")).toBe("L 9.5  P 7.5  S 11.0 mm");
      expect(text("ve-slice-axial")).toBe("7 / 10");
      for (let i = 0; i < 20; i++) act(() => void ax.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 100 })));
      expect(text("ve-position")).toBe("L 9.5  P 7.5  S 18.0 mm");
      // 冠状のスライス（P）は変わっていない
      expect(text("ve-slice-coronal")).toBe(`${Math.round(7.5) + 1} / 16`);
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
      expect(pos).not.toBe("L 9.5  P 7.5  S 9.0 mm");
      expect(pos).toMatch(/S 9\.0 mm$/); // 軸位の面内の移動では、頭尾の位置は変わらない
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
      expect(text("ve-position")).toBe("L 9.5  P 7.5  S 9.0 mm");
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
      act(() => q("ve-path-clear")!.click());
      expect(count()).toBe(0);
      act(() => q("ve-path-undo")!.click());
      expect(count()).toBe(2);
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
  });
});
