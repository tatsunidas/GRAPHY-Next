// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// アシスタントの「施設の資料」モードの DOM の煙テスト。既定（製品の使い方）のままの送信は今までどおりモデルを呼び、
// 施設の資料のモードの送信は**モデルを一度も呼ばず**、カード／「該当なし」を出す。本体の API は fetch の偽物で渡す。
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n/i18n";
import { FACILITY_FIXTURE } from "./facilityFixture";

const opened: string[] = [];
vi.mock("../help/links", () => ({ openExternal: (u: string) => opened.push(u), isSafeExternalUrl: () => true }));

const aiChat = vi.fn(async () => ({ ok: true as const, text: "製品の答え", provenance: { model: "m", endpointHost: "localhost" } }));
const resolvedNow = { ok: true, label: "local", model: "m", hasApiKey: true, local: true, thisPc: true, endpointHost: "localhost", toolMode: "none" };
const bridge = {
  aiChat,
  aiChatCancel: vi.fn(),
  aiResolve: vi.fn(async () => resolvedNow),
};
vi.mock("../desktopBridge", async (orig) => ({ ...(await orig<Record<string, unknown>>()), desktop: () => bridge }));

import { AssistantScreen } from "./AssistantScreen";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let facility: { status: number; body?: unknown };
let host: HTMLElement;
let root: Root;
const q = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
async function flush() { await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); }
async function click(id: string) { await act(async () => { q(id)!.click(); }); await flush(); }
async function ask(text: string) {
  const ta = q("assistant-input") as HTMLTextAreaElement;
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    set.call(ta, text);
    ta.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("assistant-send");
}
const ok = { status: 200, body: { state: "ok", error: null, errorPath: null, lastReadAt: 1, rev: 1, source: "setting", config: FACILITY_FIXTURE } };

beforeEach(async () => {
  resolvedNow.local = true;
  resolvedNow.thisPc = true;
  resolvedNow.endpointHost = "localhost";
  aiChat.mockImplementation(async () => ({ ok: true as const, text: "製品の答え", provenance: { model: "m", endpointHost: "localhost" } }));
  HTMLElement.prototype.scrollTo = () => undefined; // jsdom には無い
  opened.length = 0;
  aiChat.mockClear();
  facility = ok;
  vi.stubGlobal("fetch", vi.fn(async () => (facility.status === 204 ? new Response(null, { status: 204 }) : new Response(JSON.stringify(facility.body), { status: 200, headers: { "content-type": "application/json", ETag: 'W/"1"' } }))));
  localStorage.setItem("graphy.locale", "ja");
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root.render(createElement(I18nProvider, null, createElement(AssistantScreen))); });
  await flush();
  await flush();
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

describe("アシスタント: 施設の資料モード", () => {
  it("資料が無いとき（未設定）は切替を出さず、従来どおり", async () => {
    act(() => root.unmount());
    facility = { status: 204 };
    root = createRoot(host);
    await act(async () => { root.render(createElement(I18nProvider, null, createElement(AssistantScreen))); });
    await flush();
    expect(q("assistant-mode-facility")).toBeNull();
    await ask("2D の使い方");
    expect(aiChat).toHaveBeenCalledTimes(1);
  });

  it("既定は製品の使い方: 送信するとモデルを呼ぶ（施設のカードは出ない）", async () => {
    expect(q("assistant-mode-facility")).not.toBeNull();
    await ask("当直の連絡先は？");
    expect(aiChat).toHaveBeenCalledTimes(1);
    expect(q("facility-answer")).toBeNull();
  });

  it("施設の資料モード: モデルを呼ばずにカードを出し、［開く］で設定の URL が渡る", async () => {
    await click("assistant-mode-facility");
    await ask("頭部 MRI のプロトコルは？");
    expect(aiChat).not.toHaveBeenCalled();
    expect(q("facility-answer-card-mri-head")).not.toBeNull();
    expect(q("facility-answer-card-mri-head")!.textContent).toContain("撮影プロトコル › MRI");
    await click("facility-answer-open-mri-head");
    expect(opened).toEqual(["https://intranet.example.org/protocols/mri-head"]);
  });

  it("資料に無い質問: モデルを呼ばずに「該当なし」と連絡先", async () => {
    await click("assistant-mode-facility");
    await ask("明日の天気と夕食のレシピを教えて");
    expect(aiChat).not.toHaveBeenCalled();
    expect(q("facility-answer-none")).not.toBeNull();
    expect(q("facility-answer-none")!.textContent).toContain("見つかりません");
    await click("facility-answer-contact");
    expect(opened[0]).toMatch(/^mailto:rad-info@example\.org/);
  });

  it("施設の往復は、製品の使い方へ戻ったときのモデルの履歴に載らない", async () => {
    await click("assistant-mode-facility");
    await ask("当直の連絡先は？");
    await click("assistant-mode-product");
    await ask("2D の使い方");
    expect(aiChat).toHaveBeenCalledTimes(1);
    const sent = JSON.stringify((aiChat.mock.calls[0] as unknown as [{ messages: unknown }])[0].messages);
    expect(sent).not.toContain("当直の連絡先");
    expect(sent).not.toContain("内線 1234");
  });

  it("施設の資料モードでは添付・画像・音声が使えない", async () => {
    await click("assistant-mode-facility");
    expect((q("assistant-attach") as HTMLButtonElement).disabled).toBe(true);
    expect((q("assistant-attach-view") as HTMLButtonElement).disabled).toBe(true);
  });

  describe("AI で要約する（段 2）", () => {
    const sentMessages = () => (aiChat.mock.calls[0] as unknown as [{ messages: { role: string; text: string; images?: unknown }[]; tools?: unknown }])[0];
    const setCheck = async (on: boolean) => {
      const box = q("facility-summarize") as HTMLInputElement;
      if (box.checked !== on) await click("facility-summarize");
    };

    it("既定はオフ: 資料に当たっても何も送らない", async () => {
      await click("assistant-mode-facility");
      expect((q("facility-summarize") as HTMLInputElement).checked).toBe(false);
      await ask("頭部 MRI のプロトコルは？");
      expect(aiChat).not.toHaveBeenCalled();
      expect(q("facility-summary")).toBeNull();
    });

    it("オン＋ローカル宛: 確認なしで要約を呼び、送る内容は「資料の断片＋質問」の 2 つだけ", async () => {
      aiChat.mockImplementation(async () => ({ ok: true as const, text: "頭部 MRI の撮影プロトコルを見てください。", provenance: { model: "m", endpointHost: "localhost" } }));
      await click("assistant-mode-facility");
      await setCheck(true);
      await ask("頭部 MRI のプロトコルは？");
      expect(q("assistant-facility-confirm")).toBeNull();
      expect(aiChat).toHaveBeenCalledTimes(1);
      const req = sentMessages();
      expect(req.messages.map((m) => m.role)).toEqual(["system", "user"]);
      expect(req.messages[1].text).toBe("頭部 MRI のプロトコルは？");
      expect(req.messages.every((m) => !m.images)).toBe(true);
      expect(req.tools).toBeUndefined();
      const sys = req.messages[0].text;
      expect(sys).toContain("RESOURCES:");
      expect(sys).toContain("頭部 MRI の撮影プロトコル");
      expect(sys).toContain("https://intranet.example.org/protocols/mri-head");
      expect(sys).not.toContain("DOCUMENTS"); // 製品マニュアルの断片は入らない
      expect(sys).not.toContain("当直の内線は 1234"); // 当たらなかった項目は入らない
      expect(q("facility-answer-card-mri-head")).not.toBeNull(); // カードも出る
      expect(q("facility-summary")!.textContent).toContain("撮影プロトコルを見てください");
    });

    it("オン＋資料に無い質問: モデルを呼ばない（固定文のまま）", async () => {
      await click("assistant-mode-facility");
      await setCheck(true);
      await ask("明日の天気と夕食のレシピを教えて");
      expect(aiChat).not.toHaveBeenCalled();
      expect(q("facility-answer-none")).not.toBeNull();
    });

    it("院内宛（この PC の外）でも確認が出る。［やめる］で送らず、カードだけ出る", async () => {
      resolvedNow.thisPc = false;
      resolvedNow.endpointHost = "ai.example.org";
      await click("assistant-mode-facility");
      await setCheck(true);
      await ask("頭部 MRI のプロトコルは？");
      expect(aiChat).not.toHaveBeenCalled();
      expect(q("assistant-facility-confirm")!.textContent).toContain("ai.example.org");
      await click("assistant-facility-confirm-no");
      expect(aiChat).not.toHaveBeenCalled();
      expect(q("facility-answer-card-mri-head")).not.toBeNull();
      expect(q("assistant-facility-confirm")).toBeNull();
    });

    it("外部宛: 最初の 1 回だけ確認が出る。［やめる］で送らず、カードだけ出る", async () => {
      resolvedNow.local = false;
      resolvedNow.thisPc = false;
      resolvedNow.endpointHost = "ai.example.org";
      await click("assistant-mode-facility");
      await setCheck(true);
      await ask("頭部 MRI のプロトコルは？");
      expect(aiChat).not.toHaveBeenCalled();
      expect(q("assistant-facility-confirm")!.textContent).toContain("ai.example.org");
      await click("assistant-facility-confirm-no");
      expect(aiChat).not.toHaveBeenCalled();
      expect(q("facility-answer-card-mri-head")).not.toBeNull();
      expect(q("assistant-facility-confirm")).toBeNull();
    });

    it("外部宛: ［送信する］で 1 回呼ぶ。同じ会話の 2 回目は確認なし", async () => {
      resolvedNow.local = false;
      resolvedNow.thisPc = false;
      resolvedNow.endpointHost = "ai.example.org";
      aiChat.mockImplementation(async () => ({ ok: true as const, text: "答え", provenance: { model: "m", endpointHost: "ai.example.org" } }));
      await click("assistant-mode-facility");
      await setCheck(true);
      await ask("頭部 MRI のプロトコルは？");
      await click("assistant-facility-confirm-yes");
      expect(aiChat).toHaveBeenCalledTimes(1);
      await ask("胸部 CT の撮影条件を知りたい");
      expect(q("assistant-facility-confirm")).toBeNull();
      expect(aiChat).toHaveBeenCalledTimes(2);
    });

    it("要約のリンク: 設定にある URL だけ押せる。偽の URL は押せず、画像は出ない", async () => {
      aiChat.mockImplementation(async () => ({
        ok: true as const,
        text: "[頭部 MRI](https://intranet.example.org/protocols/mri-head) と [偽](https://evil.example/x) と https://evil.example/auto ![画像](https://evil.example/p.png)",
        provenance: { model: "m", endpointHost: "localhost" },
      }));
      await click("assistant-mode-facility");
      await setCheck(true);
      await ask("頭部 MRI のプロトコルは？");
      const sum = q("facility-summary")!;
      expect(sum.querySelectorAll('[data-testid="facility-summary-link"]')).toHaveLength(1);
      await act(async () => { (sum.querySelector('[data-testid="facility-summary-link"]') as HTMLElement).click(); });
      expect(opened).toEqual(["https://intranet.example.org/protocols/mri-head"]);
      expect(sum.querySelectorAll('[data-testid="facility-summary-nolink"]').length).toBeGreaterThanOrEqual(2);
      expect(sum.querySelector("a")).toBeNull();
      expect(sum.querySelector("img")).toBeNull();
      expect(sum.textContent).toContain("https://evil.example/x"); // 隠さず、文字で見せる
    });
  });
});
