// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { createRequire } from "node:module";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n/i18n";
import type { UsageState } from "../desktopBridge";
import { TOOL_IDS } from "../viewer/toolIds";
import { countTool2dUsage, MAIN_USAGE_KINDS } from "./usageFeatures";
import { UsagePanel } from "./UsagePanel";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const q = (id: string) => host.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
const click = (id: string) => act(async () => q(id)!.click());

function fakeDesktop(initial: Partial<UsageState> = {}) {
  let state: UsageState = { enabled: false, prefsError: null, statsError: null, file: "/data/usage-stats.json", rows: [], ...initial };
  const d = {
    getUsage: vi.fn(async () => state),
    setUsage: vi.fn(async (p: { enabled: boolean }) => ({ ok: true, state: (state = { ...state, ...p }) })),
    clearUsage: vi.fn(async () => ({ ok: true, state: (state = { ...state, rows: [] }) })),
    exportUsage: vi.fn(async () => ({ ok: true })),
    countUsage: vi.fn(),
  };
  (window as unknown as { graphyDesktop: unknown }).graphyDesktop = d;
  return d;
}

const mount = () => act(async () => root.render(createElement(I18nProvider, null, createElement(UsagePanel))));

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  delete (window as unknown as { graphyDesktop?: unknown }).graphyDesktop;
});

describe("設定 > 使用状況", () => {
  it("既定はオフ。オンにすると main に伝わる", async () => {
    const d = fakeDesktop();
    await mount();
    expect((q("usage-toggle") as HTMLInputElement).checked).toBe(false);
    expect(q("usage-empty")).not.toBeNull();
    await click("usage-toggle");
    expect(d.setUsage).toHaveBeenCalledWith({ enabled: true });
    expect((q("usage-toggle") as HTMLInputElement).checked).toBe(true);
  });

  it("回数を棒で出し、書き出し、消去は 2 段階", async () => {
    const d = fakeDesktop({ enabled: true, rows: [{ id: "tool2d.length", count: 4 }, { id: "main.2d", count: 1 }] });
    await mount();
    expect(q("usage-row-tool2d.length")!.textContent).toBe("tool2d.length4");
    await click("usage-export");
    expect(d.exportUsage).toHaveBeenCalled();
    await click("usage-clear");
    expect(d.clearUsage).not.toHaveBeenCalled();
    await click("usage-clear-cancel");
    await click("usage-clear");
    await click("usage-clear-ok");
    expect(d.clearUsage).toHaveBeenCalledTimes(1);
    expect(q("usage-row-main.2d")).toBeNull();
  });

  it("desktop が無ければ、使えないことだけを出す", async () => {
    await mount();
    expect(q("usage-unavailable")).not.toBeNull();
    expect(q("usage-toggle")).toBeNull();
  });
});

describe("数える機能の ID", () => {
  it("desktop の列挙と一致する", () => {
    const { FEATURES } = createRequire(import.meta.url)("../../../desktop/usageFeatures.js") as { FEATURES: string[] };
    const here = [...Object.keys(TOOL_IDS).map((k) => `tool2d.${k}`), ...Object.keys(MAIN_USAGE_KINDS).map((k) => `main.${k}`)];
    expect([...here].sort()).toEqual([...FEATURES].sort());
  });

  it("2D のツール名はキーの ID にする。知らない名前は送らない", () => {
    const d = fakeDesktop();
    countTool2dUsage(TOOL_IDS.length, TOOL_IDS);
    countTool2dUsage("NoSuchTool", TOOL_IDS);
    expect(d.countUsage.mock.calls).toEqual([["tool2d.length"]]);
  });
});
