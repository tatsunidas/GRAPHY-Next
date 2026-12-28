// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 送信画面の DOM の煙テスト: 対象は「一覧でチェックしたスタディ」。チェックした分の全シリーズが選択済みで、
// 過去分は未選択のまま並び、足し引きできる。本体の API は fetch の偽物で渡す。
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n/i18n";
import type { Study } from "../api";
import { SendDialog } from "./SendDialog";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const STUDY = {
  studyInstanceUid: "1.2.3", patientId: "P1", patientName: "N", studyDate: "20261122",
  studyDescription: null, modality: "CT", numberOfInstances: 1,
} as unknown as Study;
const STUDY_OLD = { ...STUDY, studyInstanceUid: "1.2.0", studyDate: "20251122" } as unknown as Study; // P1 の 1 年前
const STUDY_B = { ...STUDY, studyInstanceUid: "1.2.4", patientId: "P2", patientName: "M" } as unknown as Study;

let host: HTMLElement;
let root: Root;
let posted: { selections: { studyUid: string; seriesUids: string[] }[]; keyImagesOnly?: boolean; requestCommitment?: boolean } | null = null;
let commitmentStatus = "COMMITTED";
let frameRefs = 0;
let stowPosted: { selections: unknown[]; url: string; token: string } | null = null;
let stowReply: unknown = { total: 2, sent: 1, failed: 1, messages: ["9.9.1: 理由 a900"] };

const json = (body: unknown, code = 200) => new Response(JSON.stringify(body), { status: code, headers: { "content-type": "application/json" } });
function fakeHost(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input), "http://x");
  if (url.pathname === "/api/studies") return Promise.resolve(json([STUDY, STUDY_B, STUDY_OLD]));
  if (/^\/api\/studies\/[^/]+\/series$/.test(url.pathname))
    return Promise.resolve(json([
      { seriesInstanceUid: `${url.pathname.split("/")[3]}.1`, modality: "CT", seriesNumber: 1, seriesDescription: "a", numberOfInstances: 1 },
      { seriesInstanceUid: `${url.pathname.split("/")[3]}.2`, modality: "CT", seriesNumber: 2, seriesDescription: "b", numberOfInstances: 1 },
    ]));
  if (url.pathname === "/api/dicom/remote-aes") return Promise.resolve(json([{ aeTitle: "DEST", host: "127.0.0.1", port: 11112, tls: false }]));
  if (url.pathname === "/api/dicom/send/key-images") return Promise.resolve(json(frameRefs > 0 ? { keyImages: 2, keyObjects: 0, frameRefs } : { keyImages: 0, keyObjects: 0, frameRefs: 0 }));
  if (url.pathname === "/api/dicom/send/stow" && init?.method === "POST") {
    stowPosted = JSON.parse(String(init.body));
    return Promise.resolve(json(stowReply));
  }
  if (url.pathname === "/api/dicom/send" && init?.method === "POST") {
    posted = JSON.parse(String(init.body));
    return Promise.resolve(json({ total: 1, sent: 1, failed: 0, messages: [], commitmentTransactionUid: posted?.requestCommitment ? "9.9.1" : null }));
  }
  if (url.pathname === "/api/dicom/storage-commitments/9.9.1")
    return Promise.resolve(json({ transactionUid: "9.9.1", status: commitmentStatus, total: 1, failed: commitmentStatus === "PARTIAL_FAILURE" ? 1 : 0, failedSops: [], detail: null }));
  return Promise.resolve(json({ message: "unexpected " + url.pathname }, 404));
}

const render = (studies: Study[]) =>
  act(async () => {
    root.render(createElement(I18nProvider, null, createElement(SendDialog, { open: true, onClose: () => {}, studies })));
  });
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 40)); });
const run = async () => {
  await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="send-run"]')!.click(); });
  await flush();
};

beforeEach(() => {
  posted = null;
  stowPosted = null;
  frameRefs = 0;
  commitmentStatus = "COMMITTED";
  vi.stubGlobal("fetch", fakeHost);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("SendDialog の対象", () => {
  it("チェックした 2 スタディ（2 患者）の全シリーズが選択済みで、両方が送られる", async () => {
    await render([STUDY, STUDY_B]);
    await flush();
    expect(host.querySelector('[data-testid="send-target-header"]')?.textContent).toContain("Patients: 2 / studies: 3");
    expect(host.textContent).toContain("Target — studies: 2 / series: 4");
    await run();
    expect(posted?.selections.map((x) => x.studyUid).sort()).toEqual(["1.2.3", "1.2.4"]);
    expect(posted?.selections.every((x) => x.seriesUids.length === 2)).toBe(true);
  });

  it("過去分は既定で未選択で並び、チェックを入れると送られる", async () => {
    await render([STUDY]);
    await flush();
    const old = host.querySelector<HTMLInputElement>('[data-testid="send-study-check-1.2.0"]');
    expect(old).not.toBeNull();
    expect(old!.checked).toBe(false);
    expect(host.querySelector<HTMLInputElement>('[data-testid="send-study-check-1.2.3"]')!.checked).toBe(true);
    await act(async () => { old!.click(); });
    await flush();
    expect(host.textContent).toContain("Target — studies: 2 / series: 4");
    await run();
    expect(posted?.selections.map((x) => x.studyUid).sort()).toEqual(["1.2.0", "1.2.3"]);
  });

  it("シリーズを 1 つ外すと、その分だけ送られない", async () => {
    await render([STUDY]); // 1 件なら展開済み
    await flush();
    const seriesBox = Array.from(host.querySelectorAll<HTMLInputElement>("label input[type=checkbox]")).find((b) => b.checked && !b.disabled && b.closest("label")?.textContent?.includes("#1"))!;
    await act(async () => { seriesBox.click(); });
    expect(host.textContent).toContain("Target — studies: 1 / series: 1");
    await run();
    expect(posted?.selections).toEqual([{ studyUid: "1.2.3", seriesUids: ["1.2.3.2"] }]);
  });

  it("キー画像のみ: フレーム指定のキー画像があると、全体を送る注記が出る（無ければ出ない）", async () => {
    frameRefs = 1;
    await render([STUDY]);
    await flush();
    expect(host.querySelector('[data-testid="send-key-frame-note"]')).toBeNull(); // OFF の間は出ない
    const box = Array.from(host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'))
      .find((b) => b.closest("label")?.textContent?.includes("key images only"))!;
    expect(box.disabled).toBe(false);
    expect(host.querySelector('[data-testid="send-key-ko"]')).not.toBeNull(); // キー画像があれば KO の選択が出る
    await act(async () => { box.click(); });
    expect(host.querySelector('[data-testid="send-key-frame-note"]')?.textContent).toContain("(1)");
    await run();
    expect(posted?.keyImagesOnly).toBe(true);
  });

  it("負例: キー画像が無いスタディでは「キーオブジェクトも送る」を出さない", async () => {
    await render([STUDY]);
    await flush();
    expect(host.querySelector('[data-testid="send-key-ko"]')).toBeNull();
  });

  it("保管の確認: 既定は要求せず、状態も出さない。チェックすると要求し、相手が保管した結果を出す", async () => {
    await render([STUDY]);
    await flush();
    await run();
    expect(posted?.requestCommitment).toBe(false);
    expect(host.querySelector('[data-testid="send-commitment-status"]')).toBeNull();

    await act(async () => { host.querySelector<HTMLInputElement>('[data-testid="send-commitment"]')!.click(); });
    await run();
    await flush();
    expect(posted?.requestCommitment).toBe(true);
    expect(host.querySelector('[data-testid="send-commitment-status"]')?.textContent).toContain("stored all 1");
  });

  it("保管の確認: 一部失敗は件数つきで出る", async () => {
    commitmentStatus = "PARTIAL_FAILURE";
    await render([STUDY]);
    await flush();
    await act(async () => { host.querySelector<HTMLInputElement>('[data-testid="send-commitment"]')!.click(); });
    await run();
    await flush();
    expect(host.querySelector('[data-testid="send-commitment-status"]')?.textContent).toContain("could not store 1 of 1");
  });

  it("DICOMweb（STOW-RS）: 既定は従来の送り方。切り替えるとトークン欄は伏せ字で、失敗の SOP が出る", async () => {
    await render([STUDY]);
    await flush();
    // 既定は C-STORE（STOW の欄は出ない）。そのまま通すと従来の経路で送られる。
    expect(host.querySelector('[data-testid="send-stow-url"]')).toBeNull();
    await run();
    expect(posted).not.toBeNull();
    expect(stowPosted).toBeNull();
    posted = null;

    await act(async () => { host.querySelector<HTMLInputElement>('[data-testid="send-proto-stow"]')!.click(); });
    const url = host.querySelector<HTMLInputElement>('[data-testid="send-stow-url"]')!;
    const token = host.querySelector<HTMLInputElement>('[data-testid="send-stow-token"]')!;
    expect(token.type).toBe("password");
    expect(host.querySelector<HTMLButtonElement>('[data-testid="send-run"]')!.disabled).toBe(true); // URL が無いと送れない
    const set = (el: HTMLInputElement, v: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, v);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await set(url, "ftp://x/y");
    expect(host.querySelector<HTMLButtonElement>('[data-testid="send-run"]')!.disabled).toBe(true); // http(s) 以外は不可
    await set(url, "https://pacs.example.org/dicom-web");
    await set(token, "TOK");
    await run();
    expect(posted).toBeNull(); // C-STORE の経路は使わない
    expect(stowPosted?.url).toBe("https://pacs.example.org/dicom-web");
    expect(stowPosted?.token).toBe("TOK");
    expect(host.textContent).toContain("9.9.1: 理由 a900"); // 失敗の SOP を出す
    expect(JSON.stringify(Object.entries(localStorage))).not.toContain("TOK"); // トークンを保存しない
  });

  it("閉じた状態から開いても落ちない（フックの数が変わらない）", async () => {
    const mount = (open: boolean) =>
      act(async () => {
        root.render(createElement(I18nProvider, null, createElement(SendDialog, { open, onClose: () => {}, studies: [STUDY] })));
      });
    await mount(false);
    expect(host.querySelector('[data-testid="send-dialog"]')).toBeNull();
    await mount(true);
    await flush();
    expect(host.querySelector('[data-testid="send-dialog"]')).not.toBeNull();
    await mount(false);
    expect(host.querySelector('[data-testid="send-dialog"]')).toBeNull();
  });
});
