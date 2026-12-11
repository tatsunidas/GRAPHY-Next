// @vitest-environment jsdom
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../i18n/i18n";
import { MenuBar } from "./MenuBar";
import { Toolbar } from "./Toolbar";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
const calls: string[] = [];
const rec = (name: string) => () => void calls.push(name);

const handlers = {
  onImport: rec("import"),
  onRefresh: rec("refresh"),
  onOpenDb: rec("db"),
  onOpenTool: (k: string) => void calls.push(`tool:${k}`),
  onOpenViewer: (k: string) => void calls.push(`viewer:${k}`),
  onOpenSettings: rec("settings"),
  onOpenHelp: rec("help"),
  emrOpen: { onClick: rec("emr") },
};

function Bar() {
  const [open, setOpen] = useState(false);
  return createElement(Toolbar, { isStandalone: true, canImport: true, isDemo: false, ...handlers, customizeOpen: open, onCustomizeOpenChange: setOpen });
}

const render = (node: React.ReactElement) => act(() => root.render(createElement(I18nProvider, null, node)));
const bar = () => host.querySelector('[data-testid="main-toolbar"]')!;
const labels = () => [...bar().querySelectorAll("button")].map((b) => b.title);
const q = (testId: string) => host.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!;
const click = (el: Element) => act(() => void el.dispatchEvent(new MouseEvent("click", { bubbles: true })));

const DEFAULT = ["インポート", "エクスポート", "送信", "非DICOM取込", "匿名化", "タグ抽出", "タグ表示", "シリーズ抽出", "レポート", "レポート管理", "更新"];

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("graphy.locale", "ja");
  calls.length = 0;
  vi.stubGlobal("fetch", vi.fn(async () => new Response("[]", { headers: { "Content-Type": "application/json" } })));
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("メイン画面のツールバー", () => {
  it("設定が無ければ定義の順に全部出て、押すとそれぞれの操作が呼ばれる", () => {
    render(createElement(Bar));
    expect(labels().slice(0, DEFAULT.length)).toEqual(DEFAULT);
    expect(labels()).toHaveLength(20);
    for (const b of bar().querySelectorAll("button")) click(b);
    expect(calls).toEqual([
      "import", "tool:export", "tool:send", "tool:nonDicomImport", "tool:anonymizer", "tool:tagExtractor", "tool:tagViewer",
      "tool:seriesExtractor", "tool:report", "tool:reportManager", "refresh", "db", "viewer:qr", "viewer:2d", "emr", "viewer:3d",
      "viewer:mpr", "viewer:slicer", "help", "settings",
    ]);
  });

  it("右クリックの窓で隠す・並べ替える・既定に戻す。環境設定は隠せない", () => {
    render(createElement(Bar));
    act(() => void bar().dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })));
    click(q("toolbar-custom-show-export"));
    expect(labels()).not.toContain("エクスポート");
    // 非表示の項目も窓の一覧には並ぶので、1 回目はエクスポートと入れ替わるだけ
    click(q("toolbar-custom-down-import"));
    expect(labels().slice(0, 2)).toEqual(["インポート", "送信"]);
    click(q("toolbar-custom-down-import"));
    expect(labels().slice(0, 3)).toEqual(["送信", "インポート", "非DICOM取込"]);
    expect(q("toolbar-custom-show-settings").hasAttribute("disabled")).toBe(true);
    click(q("toolbar-custom-reset"));
    expect(labels().slice(0, DEFAULT.length)).toEqual(DEFAULT);
  });

  it("隠せる項目はすべてメニューからも使える", () => {
    render(createElement(Bar));
    const hideable = labels().filter((l) => l !== "環境設定");
    render(createElement(MenuBar, {
      isStandalone: true, canImport: true, isDemo: false, selectedStudyUid: null, ...handlers, onCustomizeToolbar: rec("custom"),
    } as never));
    const found = new Set<string>();
    for (const head of [...host.querySelectorAll<HTMLElement>('[data-testid^="mainscreen-menu-"]')]) {
      click(head);
      for (const b of head.parentElement!.querySelectorAll("button")) found.add(b.textContent!.trim());
    }
    expect(hideable.filter((l) => !found.has(l))).toEqual([]);
    expect(found.has("ツールバーのカスタマイズ…")).toBe(true);
  });
});
