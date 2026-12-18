// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { I18nProvider } from "../i18n/i18n";
import type { CallConfirmRequest } from "./pluginCallCore";
import { confirmPluginCall, PluginCallConfirmHost, resetPluginCallForTest } from "./pluginCallConfirm";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const REQ = (effect: CallConfirmRequest["effect"] = "write"): CallConfirmRequest => ({
  callerId: "orch", callerName: "Orch", targetId: "prov", targetName: "Prov", service: "segment_organs",
  capability: "segmentation.organs", description: "Segments organs", effect, args: { organs: "lung" },
});

let root: Root;
let host: HTMLElement;
beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(<I18nProvider><PluginCallConfirmHost /></I18nProvider>));
});
afterEach(() => {
  act(() => resetPluginCallForTest());
  act(() => root.unmount());
  host.remove();
});

const q = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;

describe("PluginCallConfirmHost", () => {
  it("shows caller, target, service and arguments; the focused default is Cancel", async () => {
    let p!: Promise<boolean>;
    act(() => { p = confirmPluginCall(REQ()); });
    expect(q("plugincall-dialog")).not.toBeNull();
    expect(q("plugincall-what")?.textContent).toContain("segment_organs");
    expect(q("plugincall-args")?.textContent).toContain("organs: lung");
    expect(document.activeElement).toBe(q("plugincall-cancel"));
    act(() => q("plugincall-cancel")!.click());
    expect(await p).toBe(false);
    expect(q("plugincall-dialog")).toBeNull();
  });

  it("Escape cancels; the Call button allows", async () => {
    let p!: Promise<boolean>;
    act(() => { p = confirmPluginCall(REQ()); });
    act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    expect(await p).toBe(false);
    act(() => { p = confirmPluginCall(REQ()); });
    act(() => q("plugincall-allow")!.click());
    expect(await p).toBe(true);
  });

  it("a second request waits for the first (one dialog at a time)", async () => {
    let a!: Promise<boolean>;
    let b!: Promise<boolean>;
    act(() => { a = confirmPluginCall(REQ()); b = confirmPluginCall({ ...REQ(), service: "probe" }); });
    expect(q("plugincall-what")?.textContent).toContain("segment_organs");
    act(() => q("plugincall-allow")!.click());
    expect(await a).toBe(true);
    expect(q("plugincall-what")?.textContent).toContain("probe");
    act(() => q("plugincall-cancel")!.click());
    expect(await b).toBe(false);
  });

  it("'do not ask again' is offered for read services and honoured; write services are always asked", async () => {
    expect(q("plugincall-remember")).toBeNull();
    let p!: Promise<boolean>;
    act(() => { p = confirmPluginCall(REQ("read")); });
    act(() => q("plugincall-remember")!.click());
    act(() => q("plugincall-allow")!.click());
    expect(await p).toBe(true);
    expect(q("plugincall-dialog")).toBeNull();
    expect(await confirmPluginCall(REQ("read"))).toBe(true); // 聞き直さない
    expect(q("plugincall-dialog")).toBeNull();
    // write は、同じ組でも毎回聞く（チェック欄も出ない）
    act(() => { void confirmPluginCall(REQ("write")); });
    expect(q("plugincall-dialog")).not.toBeNull();
    expect(q("plugincall-remember")).toBeNull();
  });
});
