// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 自動返送の設定欄の DOM の煙テスト: 既定（オフ）のまま描画 → 送信先を選ぶ → 確認なしでは保存できない →
// 確認して保存 → 状態の件数 → ［今すぐ再送］・［待ちを消す］（二段）まで通す。本体の API は fetch の偽物で渡す。
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n/i18n";
import { AutoSendSection } from "./AutoSendSection";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface Call { method: string; path: string; body: string | null }
let calls: Call[];
let status: Record<string, unknown>;
let notFound: boolean;
let host: HTMLElement;
let root: Root;

const json = (body: unknown, code = 200) =>
  new Response(JSON.stringify(body), { status: code, headers: { "content-type": "application/json" } });

function fakeHost(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const path = String(input);
  const method = init?.method ?? "GET";
  calls.push({ method, path, body: typeof init?.body === "string" ? init.body : null });
  if (notFound && path.startsWith("/api/dicom/auto-send")) return Promise.resolve(json({}, 404));
  if (path === "/api/dicom/auto-send/status") return Promise.resolve(json(status));
  if (path === "/api/dicom/remote-aes") {
    return Promise.resolve(json([{ aeTitle: "PACS1", host: "10.0.0.5", port: 104, tls: false }, { aeTitle: "PACS2", host: "10.0.0.6", port: 104, tls: false }]));
  }
  if (path === "/api/settings" && method === "PUT") {
    const b = JSON.parse(String(init?.body)) as Record<string, string>;
    status = { ...status, aeTitle: b["dicom.autoSend.aeTitle"], enabled: b["dicom.autoSend.aeTitle"] !== "" };
    return Promise.resolve(json({}));
  }
  if (path === "/api/dicom/auto-send/retry") return Promise.resolve(json({ requeued: 2 }));
  if (path === "/api/dicom/auto-send/clear") { status = { ...status, pending: 0, rejected: 0 }; return Promise.resolve(json({ removed: 3 })); }
  return Promise.resolve(json({}, 404));
}

const tick = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 20)); }); };
const q = (id: string) => host.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
async function click(id: string) { await act(async () => { q(id)!.click(); }); await tick(); }
async function choose(value: string) {
  const sel = q("auto-send-ae") as HTMLSelectElement;
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!;
    set.call(sel, value);
    sel.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

beforeEach(async () => {
  calls = [];
  notFound = false;
  status = { aeTitle: "", enabled: false, pending: 0, rejected: 0, stalled: false, lastError: null, lastSentAt: 0 };
  vi.stubGlobal("fetch", vi.fn(fakeHost));
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root.render(createElement(I18nProvider, null, createElement(AutoSendSection))); });
  await tick();
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

describe("AutoSendSection", () => {
  it("既定はオフ: 送信先は空で、保存できず、状態は「オフ」", () => {
    expect((q("auto-send-ae") as HTMLSelectElement).value).toBe("");
    expect((q("auto-send-save") as HTMLButtonElement).disabled).toBe(true);
    expect(q("auto-send-off")).not.toBeNull();
    expect(q("auto-send-confirm")).toBeNull();
  });

  it("送信先を選ぶと確認が出て、確認なしでは保存されず、確認すると設定へ書く", async () => {
    await choose("PACS1");
    expect(q("auto-send-confirm")).not.toBeNull();
    await click("auto-send-save");
    expect(calls.some((c) => c.method === "PUT")).toBe(false);
    expect(q("auto-send-msg")).not.toBeNull(); // 確認を促す文言が出る（言語に依らず、出ていることだけ見る）
    await click("auto-send-confirm");
    await click("auto-send-save");
    const put = calls.find((c) => c.method === "PUT" && c.path === "/api/settings")!;
    expect(JSON.parse(put.body!)).toEqual({ "dicom.autoSend.aeTitle": "PACS1" });
    expect(q("auto-send-off")).toBeNull();
  });

  it("待ちと拒否の件数を出し、再送と（二段の）消去を呼ぶ", async () => {
    status = { aeTitle: "PACS1", enabled: true, pending: 2, rejected: 1, stalled: true, lastError: "接続失敗", lastSentAt: 0 };
    await act(async () => { root.unmount(); });
    root = createRoot(host);
    await act(async () => { root.render(createElement(I18nProvider, null, createElement(AutoSendSection))); });
    await tick();
    expect(q("auto-send-pending")!.textContent).toBe("2");
    expect(q("auto-send-rejected")!.textContent).toBe("1");
    expect(q("auto-send-error")!.textContent).toContain("接続失敗");
    await click("auto-send-retry");
    expect(calls.some((c) => c.path === "/api/dicom/auto-send/retry" && c.method === "POST")).toBe(true);
    await click("auto-send-clear");
    expect(calls.some((c) => c.path === "/api/dicom/auto-send/clear")).toBe(false); // 1 回目は確認だけ
    await click("auto-send-clear-ok");
    expect(calls.some((c) => c.path === "/api/dicom/auto-send/clear" && c.method === "POST")).toBe(true);
  });

  it("web（REST が 404）では何も出さない", async () => {
    notFound = true;
    await act(async () => { root.unmount(); });
    root = createRoot(host);
    await act(async () => { root.render(createElement(I18nProvider, null, createElement(AutoSendSection))); });
    await tick();
    expect(q("auto-send-section")).toBeNull();
  });
});
