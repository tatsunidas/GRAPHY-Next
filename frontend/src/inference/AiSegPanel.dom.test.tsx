// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// AI 分割のパネルを開いて主要な操作を通す（backend と main の同意は偽物）。
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n/i18n";
import { AiSegPanel } from "./AiSegPanel";
import { getAiSeg, openAiSeg, requestCloseAiSeg, sendAiSegPrompt, undoAiSeg, checkAiSegAlive } from "../viewer/aiSegSession";

vi.mock("../viewer/aiMaskRoi", () => ({ createAiMaskRoi: vi.fn() }));
vi.mock("../viewer/maskOverlay", () => ({
  attachMaskOverlay: () => ({ redraw() {}, setPointer() {}, dispose() {} }),
  viewportOfTile: () => null,
}));

const calls: string[] = [];
let approve = true;
let connected = true;
let undone = true;
let foreground = 0;

const grid = { dims: [4, 3, 2], spacing: [1, 1, 1], ipp: [0, 0, 0], iop: [1, 0, 0, 0, 1, 0], sliceStep: [0, 0, 1] };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

beforeEach(() => {
  calls.length = 0;
  approve = true;
  connected = true;
  undone = true;
  foreground = 0;
  (window as unknown as { graphyDesktop: unknown }).graphyDesktop = {
    computeConfirm: async () => ({ ok: true, approved: approve }),
  };
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const path = String(url).replace(/^.*?\/api\//, "");
    calls.push(`${init?.method ?? "GET"} ${path}`);
    if (path === "inference/servers") return json([{ id: "nn", label: "院内 GPU 機", kind: "nninteractive" }]);
    if (path === "inference/interactive/sessions") return json({ requestId: "inf_1" });
    if (path.endsWith("/open")) {
      return json({ sessionId: "inf_1", server: { id: "nn", label: "院内 GPU 機", kind: "nninteractive" }, grid,
        interactions: ["point", "box", "scribble", "undo"], license: "CC BY-NC-SA 4.0", version: "1.0" });
    }
    if (!connected) return json({ error: "server-unreachable" }, 422);
    if (path.endsWith("/point")) return json({ changed: true, foreground: (foreground = 5) });
    if (path.endsWith("/undo")) return json({ undone, outcome: { changed: undone, foreground: undone ? 0 : foreground } });
    if (path.endsWith("/mask")) return new Response(new Uint8Array(24).fill(1, 0, foreground));
    return json({ ok: true });
  });
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;
const q = (testId: string) => host.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const click = (testId: string) => act(async () => void q(testId)!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
const waitFor = (fn: () => void) => act(async () => void (await vi.waitFor(fn)));

const tiles = [{ id: "t1", seriesUid: "1.2" }];
const render = (list = tiles) => act(() => root.render(createElement(I18nProvider, null, createElement(AiSegPanel, { tiles: list }))));
function mount() {
  localStorage.setItem("graphy.locale", "ja");
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  render();
}
const open = () => act(() => openAiSeg({ tileId: "t1", studyUid: "1", seriesUid: "1.2", seriesLabel: "#1 CT" }, (n) => `AI ${n}`));
const shape = { kind: "point" as const, k: 0, include: true, points: [[1, 1]] as Array<[number, number]> };
const sends = () => calls.filter((c) => c.endsWith("/open")).length;

async function connect() {
  mount();
  await open();
  await click("ai-seg-connect");
}

describe("AiSegPanel", () => {
  it("同意しなければ画像を送らない。利用条件は最初から出ている", async () => {
    approve = false;
    await connect();
    await waitFor(() => expect(q("ai-seg-notice")).not.toBeNull());
    expect(sends()).toBe(0);
    expect(q("ai-seg-license")!.textContent).toContain("非商用");
    expect(q("ai-seg-confirm")).toBeNull();
  });

  it("送るのは 1 回。点を置き、取り消し、閉じる前に確認する", async () => {
    await connect();
    await waitFor(() => expect(q("ai-seg-tool-point")).not.toBeNull());
    expect(q("ai-seg-license")!.textContent).toContain("CC BY-NC-SA 4.0");
    await act(async () => sendAiSegPrompt("point", shape, [[1, 1, 0]]));
    await waitFor(() => expect(getAiSeg().foreground).toBe(5));
    expect(q("ai-seg-count")!.dataset.total).toBe("1");

    // 確認の「戻る」で残る
    act(() => requestCloseAiSeg());
    await click("ai-seg-back");
    expect(getAiSeg().foreground).toBe(5);

    await act(async () => undoAiSeg());
    await waitFor(() => expect(getAiSeg().prompts.length).toBe(0));
    expect(getAiSeg().foreground).toBe(0);
    expect(sends()).toBe(1);
    act(() => requestCloseAiSeg());
    expect(q("ai-seg-panel")).toBeNull();
    expect(calls.some((c) => c.startsWith("DELETE"))).toBe(true);
  });

  it("切断したら、仮のマスクと指定を残さない", async () => {
    await connect();
    await waitFor(() => expect(q("ai-seg-tool-point")).not.toBeNull());
    await act(async () => sendAiSegPrompt("point", shape, [[1, 1, 0]]));
    await waitFor(() => expect(getAiSeg().foreground).toBe(5));
    connected = false;
    await act(async () => checkAiSegAlive());
    expect([getAiSeg().phase, getAiSeg().mask, getAiSeg().prompts.length]).toEqual(["failed", null, 0]);
    expect(q("ai-seg-error")!.textContent).toContain("接続できません");
    expect(q("ai-seg-confirm")).toBeNull();
  });

  it("指定先のタイルが無くなったら捨てる", async () => {
    mount();
    await open();
    render([{ id: "t1", seriesUid: "9.9" }]);
    expect(getAiSeg().target).toBeNull();
  });
});
