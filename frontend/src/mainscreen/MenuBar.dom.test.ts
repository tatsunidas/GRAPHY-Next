// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// メインウィンドウのメニューバーの DOM の煙テスト: ビューアを開くメニューの名前は「View」（ja「表示」）。
// 2D ビューアのメニューが使う「Image」（`main.menu.image`）は、そのまま残る。
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider, useI18n } from "../i18n/i18n";
import { MenuBar } from "./MenuBar";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: Root;
const opened: string[] = [];

// 言語は I18nProvider の起動時に読まれるので、切り替えは作り直す
const remount = async () => {
  await act(async () => root.unmount());
  host.remove();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
};
const render = (locale: "ja" | "en") => {
  localStorage.setItem("graphy.locale", locale);
  return act(async () => {
    root.render(
      createElement(
        I18nProvider,
        null,
        createElement(MenuBar, {
          isStandalone: true,
          canImport: true,
          isDemo: false,
          selectedStudyUid: null,
          onImport: () => {},
          onOpenTool: () => {},
          onOpenViewer: (k) => void opened.push(String(k)),
          onOpenSettings: () => {},
          onOpenDb: () => {},
          onOpenHelp: () => {},
          onRefresh: () => {},
          onCustomizeToolbar: () => {},
        }),
      ),
    );
  });
};

function Probe({ k }: { k: string }) {
  const { t } = useI18n();
  return createElement("span", { "data-testid": "probe" }, t(k as never));
}

beforeEach(() => {
  opened.length = 0;
  vi.stubGlobal("fetch", vi.fn(async () => new Response("[]", { status: 200, headers: { "content-type": "application/json" } })));
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("メインウィンドウのメニューバー", () => {
  it("ビューアを開くメニューは「View」（en）・「表示」（ja）。中身は 2D・3D・MPR・Slicer の 4 項目で、押すと開く", async () => {
    await render("en");
    const btn = host.querySelector<HTMLElement>('[data-testid="mainscreen-menu-image"]')!;
    expect(btn.textContent).toBe("View");
    expect(host.textContent).not.toContain("Image");
    await act(async () => void btn.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    const items = Array.from(host.querySelectorAll<HTMLElement>("button")).filter((b) => /2D Viewer|3D Viewer|MPR|Slicer/.test(b.textContent ?? ""));
    expect(items.length).toBeGreaterThanOrEqual(4);
    await act(async () => void items[0].dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(opened).toEqual(["2d"]);
    await remount();
    await render("ja");
    expect(host.querySelector('[data-testid="mainscreen-menu-image"]')!.textContent).toBe("表示");
  });

  it("2D ビューアのメニューが使う main.menu.image は、そのまま「Image」（ja「画像」）（負例: 変えていない）", async () => {
    localStorage.setItem("graphy.locale", "en");
    await act(async () => root.render(createElement(I18nProvider, null, createElement(Probe, { k: "main.menu.image" }))));
    expect(host.querySelector('[data-testid="probe"]')!.textContent).toBe("Image");
    await remount();
    localStorage.setItem("graphy.locale", "ja");
    await act(async () => root.render(createElement(I18nProvider, null, createElement(Probe, { k: "main.menu.image" }))));
    expect(host.querySelector('[data-testid="probe"]')!.textContent).toBe("画像");
  });
});
