// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 3D ビューアのメニューバーの DOM 煙テスト: 「設定」メニューに Cinematic の設定と「VR プリセットで陰影も切り替える」があり、
// 「表示」には Cinematic が無いこと、項目を押すとコールバックが呼ばれてメニューが閉じること、メニューが同時に 1 つだけ開くことを確かめる。
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n/i18n";
import { Viewer3DMenuBar } from "./Viewer3DMenuBar";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const onOpenCinematic = vi.fn();
const onTogglePresetShading = vi.fn();

function render(presetShading: boolean): void {
  act(() => {
    root.render(
      createElement(
        I18nProvider,
        null,
        createElement(Viewer3DMenuBar, {
          onOpenCinematic,
          onOpenSmoothing: () => undefined,
          onOpenReprState: () => undefined,
          presetShading,
          onTogglePresetShading,
          rotateMode: "camera",
          onSetRotate: () => undefined,
        }),
      ),
    );
  });
}
const q = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = (el: Element | null) => {
  expect(el).not.toBeNull();
  act(() => {
    el!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
};
const viewBtn = () => Array.from(host.querySelectorAll("button")).find((b) => b.textContent === "表示" || b.textContent === "View") ?? null;

beforeEach(() => {
  localStorage.clear();
  onOpenCinematic.mockReset();
  onTogglePresetShading.mockReset();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("Viewer3DMenuBar 設定メニュー", () => {
  it("閉じているときは項目が出ない。「設定」を押すと Cinematic の設定とプリセット陰影の項目が出る", () => {
    render(true);
    expect(q("viewer3d-menu-settings")).not.toBeNull();
    expect(q("viewer3d-menu-cinematic")).toBeNull();
    click(q("viewer3d-menu-settings"));
    expect(q("viewer3d-menu-cinematic")).not.toBeNull();
    expect(q("viewer3d-menu-preset-shading")).not.toBeNull();
  });

  it("「表示」メニューに Cinematic の設定は無い（設定へ移した）。平滑化は残っている", () => {
    render(true);
    click(viewBtn());
    expect(q("viewer3d-menu-smoothing")).not.toBeNull();
    expect(q("viewer3d-menu-cinematic")).toBeNull();
    expect(host.textContent).not.toMatch(/Cinematic/);
  });

  it("Cinematic を押すとコールバックが 1 回呼ばれ、メニューが閉じる", () => {
    render(true);
    click(q("viewer3d-menu-settings"));
    click(q("viewer3d-menu-cinematic"));
    expect(onOpenCinematic).toHaveBeenCalledTimes(1);
    expect(q("viewer3d-menu-cinematic")).toBeNull();
  });

  it("チェック項目: 状態が aria-checked と ✓ に出る。押すと切り替えのコールバックが呼ばれる（状態の持ち主は親）", () => {
    render(true);
    click(q("viewer3d-menu-settings"));
    let b = q("viewer3d-menu-preset-shading")!;
    expect(b.getAttribute("aria-checked")).toBe("true");
    expect(b.textContent).toContain("✓");
    click(b);
    expect(onTogglePresetShading).toHaveBeenCalledTimes(1);
    render(false);
    click(q("viewer3d-menu-settings"));
    b = q("viewer3d-menu-preset-shading")!;
    expect(b.getAttribute("aria-checked")).toBe("false");
    expect(b.textContent).not.toContain("✓");
  });

  it("メニューは同時に 1 つだけ開く（設定を開いてから表示を押すと設定が閉じる）。外側のクリックでも閉じる", () => {
    render(true);
    click(q("viewer3d-menu-settings"));
    expect(q("viewer3d-menu-cinematic")).not.toBeNull();
    click(viewBtn());
    expect(q("viewer3d-menu-cinematic")).toBeNull();
    expect(q("viewer3d-menu-smoothing")).not.toBeNull();
    click(q("viewer3d-menu-settings"));
    expect(q("viewer3d-menu-smoothing")).toBeNull();
    click(document.body);
    expect(q("viewer3d-menu-cinematic")).toBeNull();
  });
});
