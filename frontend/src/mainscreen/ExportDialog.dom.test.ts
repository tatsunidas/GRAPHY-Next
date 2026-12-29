// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// エクスポート画面の DOM の煙テスト: 書き出しを完了 → 閉じる → 開き直す、で前回の完了メッセージが残らないこと。
// 本体の API は fetch の偽物、デスクトップの橋（出力先の選択）は偽物で渡す。
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n/i18n";
import type { Study } from "../api";
import { ExportDialog } from "./ExportDialog";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const STUDY = {
  studyInstanceUid: "1.2.3", patientId: "P1", patientName: "N", studyDate: "20261122",
  studyDescription: null, modality: "CT", numberOfInstances: 1,
} as unknown as Study;

const STUDY_OLD = { ...STUDY, studyInstanceUid: "1.2.0", studyDate: "20251122" } as unknown as Study; // P1 の 1 年前
const STUDY_B = { ...STUDY, studyInstanceUid: "1.2.4", patientId: "P2", patientName: "M" } as unknown as Study;
let host: HTMLElement;
let root: Root;
let failJob = false;
let posted: { selections: { studyUid: string; seriesUids: string[] }[]; anonymize?: unknown } | null = null;
let planIncluded = 3;

const json = (body: unknown, code = 200) => new Response(JSON.stringify(body), { status: code, headers: { "content-type": "application/json" } });
function fakeHost(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input), "http://x");
  if (url.pathname === "/api/studies") return Promise.resolve(json([STUDY, STUDY_B, STUDY_OLD]));
  if (/^\/api\/studies\/[^/]+\/series$/.test(url.pathname))
    return Promise.resolve(json([
      { seriesInstanceUid: `${url.pathname.split("/")[3]}.1`, modality: "CT", seriesNumber: 1, seriesDescription: "a", numberOfInstances: 1 },
      { seriesInstanceUid: `${url.pathname.split("/")[3]}.2`, modality: "CT", seriesNumber: 2, seriesDescription: "b", numberOfInstances: 1 },
    ]));
  if (url.pathname === "/api/reports/key-images") {
    // 1.2.3 だけキー画像がある（確定済み 1 枚＋下書き 1 枚、別シリーズ。KO 1 件。うち 1 枚はフレーム指定）。1.2.4 は無し。
    return Promise.resolve(json(url.searchParams.get("studyUid") === "1.2.3"
      ? { images: [{ sop: "k1", series: "1.2.3.1" }, { sop: "k2", series: "1.2.3.2" }], kos: [{ sop: "ko1", series: "1.2.3.1" }], frameRefSops: ["k2"] }
      : { images: [], kos: [], frameRefSops: [] }));
  }
  if (url.pathname === "/api/export/jobs" && init?.method === "POST") {
    posted = JSON.parse(String(init.body));
    return Promise.resolve(json({ jobId: "j1", state: failJob ? "FAILED" : "DONE", total: 1, processed: 1, outputPath: "/out/exp", error: failJob ? "boom" : null }));
  }
  if (url.pathname === "/api/export/anonymize-plan") {
    return Promise.resolve(json({ total: 5, included: planIncluded, patients: 1, excluded: [
      { seriesUid: "s9", seriesNumber: 901, modality: "SC", description: "dose", burn: 1, document: 0, other: 0 },
      { seriesUid: "s8", seriesNumber: 900, modality: "SR", description: "rep", burn: 0, document: 1, other: 0 },
    ] }));
  }
  return Promise.resolve(json({ message: "unexpected " + url.pathname }, 404));
}

const render = (open: boolean, studies: Study[] = [STUDY]) =>
  act(async () => {
    root.render(createElement(I18nProvider, null, createElement(ExportDialog, { open, onClose: () => {}, studies })));
  });
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });
const chooseReal = () => act(async () => { host.querySelector<HTMLInputElement>('[data-testid="export-identity-real"]')!.click(); });
const done = () => host.querySelector('[data-testid="export-done"]');

beforeEach(async () => {
  failJob = false;
  posted = null;
  planIncluded = 3;
  vi.stubGlobal("fetch", fakeHost);
  (window as unknown as { graphyDesktop: unknown }).graphyDesktop = { pickDirectory: async () => "/out" };
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  delete (window as unknown as { graphyDesktop?: unknown }).graphyDesktop;
  vi.unstubAllGlobals();
});

describe("ExportDialog のログ", () => {
  it("完了メッセージが出て、閉じて開き直すと消えている", async () => {
    await render(true);
    await flush();
    await chooseReal();
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="export-run"]')!.click(); });
    await flush();
    expect(done()?.textContent).toContain("/out/exp"); // 前提: 出ている

    await render(false);
    await render(true);
    await flush();
    expect(done()).toBeNull();
  });

  it("失敗メッセージも、閉じて開き直すと消えている", async () => {
    failJob = true;
    await render(true);
    await flush();
    await chooseReal();
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="export-run"]')!.click(); });
    await flush();
    expect(host.textContent).toContain("boom"); // 前提: 出ている

    await render(false);
    await render(true);
    await flush();
    expect(host.textContent).not.toContain("boom");
  });

  it("チェックした 2 スタディ（2 患者）の全シリーズが初期チェックされ、両方が書き出される", async () => {
    await render(true, [STUDY, STUDY_B]);
    await flush();
    expect(host.querySelector('[data-testid="export-target-header"]')?.textContent).toContain("Patients: 2 / studies: 3");
    expect(host.textContent).toContain("Target — studies: 2 / series: 4");
    await chooseReal();
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="export-run"]')!.click(); });
    await flush();
    expect(posted?.selections.map((x) => x.studyUid).sort()).toEqual(["1.2.3", "1.2.4"]);
    expect(posted?.selections.every((x) => x.seriesUids.length === 2)).toBe(true);
  });

  it("展開してシリーズを 1 つ外すと、その分だけ送られない", async () => {
    await render(true, [STUDY]); // 1 件なら展開済み
    await flush();
    const boxes = Array.from(host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')).filter((b) => !b.hasAttribute("data-testid"));
    const seriesBox = boxes.find((b) => b.closest("label"))!;
    await act(async () => { seriesBox.click(); });
    expect(host.textContent).toContain("Target — studies: 1 / series: 1");
    await chooseReal();
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="export-run"]')!.click(); });
    await flush();
    expect(posted?.selections).toEqual([{ studyUid: "1.2.3", seriesUids: ["1.2.3.2"] }]);
  });

  it("過去のスタディもツリーに並び、既定は未選択。チェックを入れると、そのスタディも書き出される", async () => {
    await render(true, [STUDY]); // P1 のチェックは 1 件。過去分 1.2.0 も並ぶ
    await flush();
    const old = host.querySelector<HTMLInputElement>('[data-testid="export-study-check-1.2.0"]');
    expect(old).not.toBeNull();
    expect(old!.checked).toBe(false); // 過去分は既定で選ばれない
    expect(host.querySelector<HTMLInputElement>('[data-testid="export-study-check-1.2.3"]')!.checked).toBe(true);
    await act(async () => { old!.click(); });
    await flush();
    expect(host.textContent).toContain("Target — studies: 2 / series: 4");
    await chooseReal();
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="export-run"]')!.click(); });
    await flush();
    expect(posted?.selections.map((x) => x.studyUid).sort()).toEqual(["1.2.0", "1.2.3"]);
  });

  it("キー画像のみ: ON でシリーズの選択を無視して sopUids つきで送り、キー画像の無いスタディは出さない", async () => {
    await render(true, [STUDY, STUDY_B]);
    await flush();
    const key = host.querySelector<HTMLInputElement>('[data-testid="export-key-only"]')!;
    expect(key.disabled).toBe(false);
    expect(host.querySelector<HTMLInputElement>('[data-testid="export-key-ko"]')?.checked).toBe(true); // 対照: あれば出る・既定 ON
    expect(host.querySelector('[data-testid="export-key-count"]')?.textContent).toContain("2"); // 件数は API の images の数
    await act(async () => { key.click(); });
    expect(host.querySelector('[data-testid="export-key-note"]')?.textContent).toContain("1 studies without key images");
    expect(host.querySelector('[data-testid="export-key-note"]')?.textContent).toContain("(1)"); // フレーム指定 1 枚
    await chooseReal();
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="export-run"]')!.click(); });
    await flush();
    expect(posted?.selections).toEqual([{ studyUid: "1.2.3", seriesUids: ["1.2.3.1", "1.2.3.2"], sopUids: ["k1", "k2", "ko1"] }]);
  });

  it("キー画像のみ: KO を外すと KO は含まれない", async () => {
    await render(true, [STUDY]);
    await flush();
    await act(async () => { host.querySelector<HTMLInputElement>('[data-testid="export-key-only"]')!.click(); });
    await act(async () => { host.querySelector<HTMLInputElement>('[data-testid="export-key-ko"]')!.click(); });
    await chooseReal();
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="export-run"]')!.click(); });
    await flush();
    expect(posted?.selections).toEqual([{ studyUid: "1.2.3", seriesUids: ["1.2.3.1", "1.2.3.2"], sopUids: ["k1", "k2"] }]);
  });

  it("負例: キー画像が 1 件も無ければ「キー画像のみ」は押せず、通常どおり全シリーズが送られる（sopUids なし）", async () => {
    await render(true, [STUDY_B]);
    await flush();
    expect(host.querySelector<HTMLInputElement>('[data-testid="export-key-only"]')!.disabled).toBe(true);
    expect(host.querySelector('[data-testid="export-key-ko"]')).toBeNull(); // キー画像が無いときは KO の選択を出さない
    await chooseReal();
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="export-run"]')!.click(); });
    await flush();
    expect(posted?.selections).toEqual([{ studyUid: "1.2.4", seriesUids: ["1.2.4.1", "1.2.4.2"] }]);
  });
});

describe("ExportDialog の患者情報", () => {
  const run = () => host.querySelector<HTMLButtonElement>('[data-testid="export-run"]')!;
  const radio = (v: string) => host.querySelector<HTMLInputElement>(`[data-testid="export-identity-${v}"]`)!;
  const click = (el: HTMLElement) => act(async () => { el.click(); });

  it("どちらも選んでいない状態で開き、選ぶまで書き出せない。書き出した後と開き直しで、また未選択", async () => {
    await render(true);
    await flush();
    expect([radio("real").checked, radio("anon").checked, run().disabled]).toEqual([false, false, true]);
    await click(run());
    expect(posted).toBeNull();

    await click(radio("real"));
    expect(run().disabled).toBe(false);
    await click(run());
    await flush();
    expect(posted).not.toBeNull();
    expect(posted?.anonymize).toBeUndefined();
    expect([radio("real").checked, run().disabled]).toEqual([false, true]);

    await click(radio("real"));
    await render(false);
    await render(true);
    await flush();
    expect([radio("real").checked, run().disabled]).toEqual([false, true]);
  });

  it("匿名化を選ぶと、入る件数と除く件数を出し、指定の名前と ID で送る", async () => {
    await render(true);
    await flush();
    await click(radio("anon"));
    await flush();
    const text = host.querySelector('[data-testid="export-anon-plan"]')!.textContent!;
    expect(text).toContain("3 of 5 instance(s) will be exported; 2 will be left out.");
    expect(text).toContain("no usable mask: 1 (#901 SC dose)");
    expect(text).toContain("cannot be reliably cleaned: 1 (#900 SR rep)");
    await click(run());
    await flush();
    expect(posted?.anonymize).toEqual({ patientName: "de-identified", patientId: "ANON-0001" });
  });

  it("負例: 全部除かれるときは書き出せない", async () => {
    planIncluded = 0;
    await render(true);
    await flush();
    await click(radio("anon"));
    await flush();
    expect(host.querySelector('[data-testid="export-anon-plan"]')).not.toBeNull();
    expect(run().disabled).toBe(true);
  });
});
