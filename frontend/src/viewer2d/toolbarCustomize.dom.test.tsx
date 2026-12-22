// @vitest-environment jsdom
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../i18n/i18n";
import { TOOL_IDS } from "../viewer/toolIds";
import { Viewer2DMenuBar } from "./Viewer2DMenuBar";
import { Viewer2DToolbar, type ViewerActions } from "./Viewer2DToolbar";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
const calls: string[] = [];
const actions = new Proxy({} as ViewerActions, {
  get: (_t, name: string) => (a: unknown) => void calls.push(typeof a === "string" || typeof a === "boolean" ? `${name}:${a}` : name),
});

function Bar({ tool }: { tool: string }) {
  const [open, setOpen] = useState(false);
  return createElement(Viewer2DToolbar, {
    actions, layoutCols: 0, refLines: false, activeTool: tool, selectedCount: 0, targetCount: 1,
    customizeOpen: open, onCustomizeOpenChange: setOpen,
  });
}

const render = (node: React.ReactElement) => act(() => root.render(createElement(I18nProvider, null, node)));
const bar = () => host.querySelector('[data-testid="viewer2d-toolbar"]')!;
const row = () => bar().firstElementChild!;
/** 行の中身を左から。区切りは "|"。 */
const layout = () =>
  [...row().children].map((w) => {
    const el = (w.firstElementChild ?? w) as HTMLElement;
    if (el.dataset.sep !== undefined) return "|";
    return el.title || el.textContent!.trim();
  });
const q = (testId: string) => host.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!;
const click = (el: Element) => act(() => void el.dispatchEvent(new MouseEvent("click", { bubbles: true })));
const openDialog = () => act(() => void bar().dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })));

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("graphy.locale", "ja");
  calls.length = 0;
  vi.stubGlobal("fetch", vi.fn(async () => new Response("[]", { headers: { "Content-Type": "application/json" } })));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("2D ビューアのツールバー", () => {
  it("設定が無ければこれまでと同じ並びと区切りで、押すとそれぞれの操作が呼ばれる", () => {
    render(createElement(Bar, { tool: TOOL_IDS.windowLevel }));
    const l = layout();
    expect(l).toHaveLength(24); // 項目 19（ブラシ径を除く）+ 区切り 4 + 対象の表示
    expect(l.flatMap((v, i) => (v === "|" ? [i] : []))).toEqual([1, 7, 11, 18]);
    for (const b of row().querySelectorAll("button")) click(b);
    expect(calls).toEqual([
      "setSyncTargets:true", "setSyncTargets:false", "toggleRefLines", `setTool:${TOOL_IDS.crossPoint}`, `setTool:${TOOL_IDS.roiRange}`,
      `setTool:${TOOL_IDS.windowLevel}`, `setTool:${TOOL_IDS.pan}`, `setTool:${TOOL_IDS.zoom}`,
      "invert", "openLut", "rotate90", "flipH", "flipV", "fit", "reset", "undo", "redo",
    ]);
  });

  it("隠す・並べ替える。グループを全部隠すと区切りも消える。既定に戻せる", () => {
    render(createElement(Bar, { tool: TOOL_IDS.windowLevel }));
    const before = layout();
    openDialog();
    click(q("toolbar-custom-show-layout"));
    expect(layout()[0]).not.toBe("|");
    expect(layout().filter((v) => v === "|")).toHaveLength(3);
    for (const id of ["wl", "pan", "zoom"]) click(q(`toolbar-custom-show-${id}`));
    expect(layout().filter((v) => v === "|")).toHaveLength(2);
    click(q("toolbar-custom-down-fit"));
    const ids = [...row().querySelectorAll('[data-testid^="toolbar-"]')].map((e) => e.getAttribute("data-testid"));
    expect(ids.slice(-2)).toEqual(["toolbar-reset", "toolbar-fit"]);
    click(q("toolbar-custom-reset"));
    expect(layout()).toEqual(before);
  });

  it("ブラシ径はブラシの使用中だけ出て、隠せない", () => {
    localStorage.setItem("graphy.toolbar", JSON.stringify({ viewer2d: { hidden: ["brushSize"], order: [] } }));
    render(createElement(Bar, { tool: TOOL_IDS.brush }));
    expect(row().querySelector('input[type="number"]')).not.toBeNull();
    render(createElement(Bar, { tool: TOOL_IDS.pan }));
    expect(row().querySelector('input[type="number"]')).toBeNull();
  });

  it("隠せる項目はすべてメニューからも使える", () => {
    render(createElement(Bar, { tool: TOOL_IDS.windowLevel }));
    openDialog();
    const labels = [...host.querySelectorAll('[data-testid="toolbar-custom-row"] label')].map((e) => e.textContent!.trim());
    expect(labels).toHaveLength(19);
    render(createElement(Viewer2DMenuBar, {
      actions, onCustomizeToolbar: () => {}, refLines: false, panelVisible: false, scaleBarOn: false, activeTool: TOOL_IDS.windowLevel,
      gridRows: 0, gridCols: 0, isDemo: false, onClose: () => {},
      hanging: { open: () => {}, undo: () => {}, canUndo: false, manage: () => {}, saveCurrent: () => {} },
    }));
    let menus = "";
    for (const head of [...host.querySelectorAll<HTMLElement>('[data-testid^="viewer2d-menu-"]')]) {
      click(head);
      // ドロップダウンは body に出す（プラグインの窓の下に隠れないため）。
      const dd = document.querySelector('[data-testid="viewer2d-dropdown"]');
      expect(dd, head.textContent ?? "").not.toBeNull();
      menus += dd!.textContent;
    }
    expect(labels.filter((l) => !menus.includes(l))).toEqual([]);
  });
});
