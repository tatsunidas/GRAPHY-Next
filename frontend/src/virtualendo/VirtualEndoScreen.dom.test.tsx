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
vi.mock("./loadVolume", () => ({ loadVirtualEndoVolume: (...a: unknown[]) => loadSpy(...a) }));
const fakeView = { setRotateMode: vi.fn(), setAxesEnabled: vi.fn(), resize: vi.fn(), destroy: vi.fn(), snapOrientation: vi.fn() };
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
  createSpy.mockClear();
  Object.values(fakeView).forEach((f) => f.mockClear());
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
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

    it("十字線: 軸位では、冠状の面が横線・矢状の面が縦線", () => {
      expect(q("ve-cross-axial-coronal")!.getAttribute("y1")).toBe(q("ve-cross-axial-coronal")!.getAttribute("y2"));
      expect(q("ve-cross-axial-sagittal")!.getAttribute("x1")).toBe(q("ve-cross-axial-sagittal")!.getAttribute("x2"));
    });
  });
});
