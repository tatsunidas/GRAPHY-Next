// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 「検査の一括操作」タブの DOM の煙テスト。本体の API は fetch の偽物、DB フォルダの一覧は desktop の偽物で渡す。
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../../i18n/i18n";
import { BulkTab, PAGE_SIZE } from "./BulkTab";
import { changedStudyUids, planOf, recordReasonCounts } from "./bulkView";
import type { BulkItem, BulkJobStatus } from "./bulkApi";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TOTAL = PAGE_SIZE + 5; // 2 頁になる数
const uids = Array.from({ length: TOTAL }, (_, i) => `s${String(i).padStart(3, "0")}`);
let locks: Set<string>;
let reasons: Record<string, string[]>;
let calls: { method: string; path: string; body?: any }[];
/** ジョブの問い合わせに順に返す状態。 */
let polls: Partial<BulkJobStatus>[];
let pending: string[];

const json = (body: unknown, code = 200) =>
  new Response(JSON.stringify(body), { status: code, headers: { "content-type": "application/json" } });
const jobStatus = (over: Partial<BulkJobStatus>): BulkJobStatus => ({
  jobId: "j1", operation: "move", state: "RUNNING", phase: "copying", total: 10, processed: 1, targetStudies: 2,
  doneStudies: 0, skipped: [], failed: [], copiedOnly: [], error: null, ...over,
});

function fakeHost(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input), "http://x");
  const method = init?.method ?? "GET";
  const body = init?.body ? JSON.parse(String(init.body)) : undefined;
  calls.push({ method, path: url.pathname + url.search, body });
  if (url.pathname === "/api/studies")
    return Promise.resolve(json(uids.map((u) => ({
      studyInstanceUid: u, patientId: `ID-${u}`, patientName: `Name-${u}`, studyDate: "20261130",
      studyDescription: "d", modality: "CT", numberOfInstances: 1,
    }))));
  if (url.pathname === "/api/dbadmin/retention/holds") {
    if (method === "POST") (body.studyUids as string[]).forEach((u) => (body.locked ? locks.add(u) : locks.delete(u)));
    return Promise.resolve(json([...locks].map((u) => ({ studyUid: u, lockedAt: "x", studyExists: true }))));
  }
  if (url.pathname === "/api/dbadmin/retention/status") return Promise.resolve(json({ cacheMode: false }));
  if (url.pathname === "/api/dbadmin/hidden") return Promise.resolve(json(["s001"]));
  if (url.pathname === "/api/dbadmin/bulk/preflight") {
    pending = body.studyUids;
    return Promise.resolve(json({
      previewId: "p1", operation: body.operation, deleteFiles: true, cacheMode: false,
      items: pending.map((u) => ({ studyUid: u, patientId: u, patientName: u, studyDate: null, modality: "CT",
        instances: 2, sizeBytes: 100, reasons: body.operation === "copy" ? [] : (reasons[u] ?? []) })),
    }));
  }
  if (url.pathname === "/api/dbadmin/bulk/jobs" && method === "POST") return Promise.resolve(json(jobStatus({})));
  if (url.pathname === "/api/dbadmin/bulk/jobs/j1/cancel") return Promise.resolve(json(jobStatus({})));
  if (url.pathname === "/api/dbadmin/bulk/jobs/j1") {
    const next = polls.length > 1 ? polls.shift()! : polls[0];
    return Promise.resolve(json(jobStatus(next ?? { state: "DONE", doneStudies: 2 })));
  }
  return Promise.resolve(json({ message: "unexpected " + url.pathname }, 404));
}

let host: HTMLElement;
let root: Root;
let changed: number;

const flush = (ms = 40) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const el = <T extends HTMLElement = HTMLElement>(id: string) => host.querySelector<T>(`[data-testid="${id}"]`);
const click = async (id: string) => {
  const target = el(id);
  expect(target, id).not.toBeNull();
  await act(async () => { target!.click(); });
  await flush();
};
const rowCount = () => host.querySelectorAll('[data-testid^="bulk-row-"]').length;
const sent = (path: string) => calls.filter((c) => c.method === "POST" && c.path === path);

beforeEach(async () => {
  localStorage.clear();
  locks = new Set();
  reasons = {};
  calls = [];
  polls = [{ state: "DONE", doneStudies: 2 }];
  changed = 0;
  vi.stubGlobal("fetch", fakeHost);
  (window as any).graphyDesktop = {
    dbFoldersList: async () => ({ folders: [{ path: "/db/target", isDefault: false, exists: true, active: false }] }),
  };
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root.render(createElement(I18nProvider, null, createElement(BulkTab, { onChanged: () => changed++, pollMs: 5 })));
  });
  await flush();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  delete (window as any).graphyDesktop;
  vi.unstubAllGlobals();
});

describe("検査の一括操作タブ", () => {
  it("条件が空の検索は何も取りに行かず、全件は専用のボタンで出す。全件選択は全部の頁に効く", async () => {
    await click("bulk-search-submit");
    expect(el("bulk-search-hint")).not.toBeNull();
    expect(calls.some((c) => c.path.startsWith("/api/studies"))).toBe(false);

    await click("bulk-search-all");
    expect(rowCount()).toBe(PAGE_SIZE);
    expect(el("bulk-count")?.textContent).toBe(`Selected 0 of ${TOTAL} results`);
    expect(el<HTMLButtonElement>("bulk-delete")?.disabled).toBe(true);

    await click("bulk-select-all");
    expect(el("bulk-count")?.textContent).toBe(`Selected ${TOTAL} of ${TOTAL} results`);
    // 全件を出し直すと、条件欄に前の入力は残らない
    const box = el<HTMLInputElement>("bulk-search-patientId")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box, "s0");
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(box.value).toBe("s0");
    await click("bulk-search-all");
    expect(el<HTMLInputElement>("bulk-search-patientId")!.value).toBe("");
    await click("bulk-select-all");
    await click("bulk-delete");
    expect(sent("/api/dbadmin/bulk/preflight")[0].body.studyUids.length).toBe(TOTAL);
    expect(el("bulk-summary")?.textContent).toBe(`Selected: ${TOTAL}. To be processed: ${TOTAL}`);
  });

  it("患者 ID の一致の方式を選ぶと、検索の要求に乗る", async () => {
    const set = async (testid: string, proto: { prototype: object }, event: string, value: string) => {
      const node = el(testid)!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(proto.prototype, "value")!.set!.call(node, value);
        node.dispatchEvent(new Event(event, { bubbles: true }));
      });
      await flush();
    };
    await set("bulk-search-patientId", HTMLInputElement, "input", "P1");
    await set("bulk-match-id", HTMLSelectElement, "change", "exact");
    await click("bulk-search-submit");
    const searched = calls.filter((c) => c.path.startsWith("/api/studies")).pop()!.path;
    expect(searched).toBe("/api/studies?patientId=P1&patientIdMatch=exact");
  });

  it("ロックと解除をまとめてできる。解除は確認してから", async () => {
    await click("bulk-search-all");
    await click("bulk-check-s000");
    await click("bulk-check-s002");
    await click("bulk-lock");
    expect(host.querySelectorAll('[data-testid="bulk-locked-mark"]').length).toBe(2);

    await click("bulk-unlock");
    expect(sent("/api/dbadmin/retention/holds").length).toBe(1); // まだ送らない
    await click("bulk-unlock-yes");
    expect(sent("/api/dbadmin/retention/holds")[1].body).toEqual({ studyUids: ["s000", "s002"], locked: false });
    expect(host.querySelectorAll('[data-testid="bulk-locked-mark"]').length).toBe(0);
  });

  it("確認の内訳: 必ず除く検査は処理数に入らず、理由を選ぶと処理数が減る。除外の指定を送る", async () => {
    reasons = { s000: ["lock"], s001: ["report"], s002: ["report", "roi"] };
    await click("bulk-search-all");
    for (const u of ["s000", "s001", "s002", "s003"]) await click(`bulk-check-${u}`);
    await click("bulk-delete");
    expect(el("bulk-run")?.textContent).toBe("Delete (3)");
    await click("bulk-exclude-roi");
    expect(el("bulk-run")?.textContent).toBe("Delete (2)");
    await click("bulk-exclude-report");
    expect(el("bulk-run")?.textContent).toBe("Delete (1)");
    await click("bulk-run");
    await flush();
    expect(sent("/api/dbadmin/bulk/jobs")[0].body.excludeReasons.sort()).toEqual(["report", "roi"]);
    expect(changed).toBe(1);
    expect(el("bulk-count")?.textContent).toBe(`Selected 0 of ${TOTAL} results`); // 読み直して選択は外れる
  });

  it("移動は移し先を選んで実行し、コピー中は中止できて、削除中は中止できない", async () => {
    polls = [{ state: "RUNNING", phase: "copying" }];
    await click("bulk-search-all");
    await click("bulk-check-s000");
    await click("bulk-move");
    await click("bulk-run");
    expect(sent("/api/dbadmin/bulk/jobs")[0].body.targetFolder).toBe("/db/target");
    expect(el("bulk-close")).toBeNull(); // 実行中は閉じられない
    expect(el<HTMLButtonElement>("bulk-stop")?.disabled).toBe(false);

    polls = [{ state: "RUNNING", phase: "deleting" }];
    await flush();
    expect(el<HTMLButtonElement>("bulk-stop")?.disabled).toBe(true);
    polls = [{ state: "DONE", phase: "deleting", doneStudies: 1,
      copiedOnly: [{ studyUid: "s000", reason: "lock", files: 0, message: null }] }];
    await flush();
    expect(el("bulk-result")?.textContent).toContain("Studies moved: 1");
    expect(el("bulk-result-copied-only")?.textContent).toContain("locked");
    expect(el("bulk-close")).not.toBeNull();
  });

  it("中止を押すと中止の要求を 1 回だけ送る", async () => {
    polls = [{ state: "RUNNING", phase: "copying" }];
    await click("bulk-search-all");
    await click("bulk-check-s000");
    await click("bulk-copy");
    await click("bulk-run");
    await click("bulk-stop");
    await flush();
    expect(sent("/api/dbadmin/bulk/jobs/j1/cancel").length).toBe(1);
    polls = [{ state: "CANCELLED", phase: "copying" }];
    await flush();
    expect(el("bulk-result")?.textContent).toContain("Nothing was transferred");
  });

  it("Esc はアプリ全体の「閉じる」に渡さない。実行中は何もせず、確認の窓では窓だけを閉じる", async () => {
    // アプリ全体の Esc（下の DB 管理の窓ごと閉じる）の代わり
    const appClose = vi.fn();
    const appListener = (e: KeyboardEvent) => { if (e.key === "Escape") appClose(); };
    window.addEventListener("keydown", appListener);
    const pressEscape = async () => {
      await act(async () => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
      await flush();
    };
    try {
      await click("bulk-search-all");
      await click("bulk-check-s000");
      await click("bulk-delete");
      await pressEscape();
      expect(el("bulk-dialog")).toBeNull();
      expect(appClose).not.toHaveBeenCalled();

      polls = [{ state: "RUNNING", phase: "deleting", operation: "delete" }];
      await click("bulk-delete");
      await click("bulk-run");
      await pressEscape();
      expect(el("bulk-dialog")).not.toBeNull();
      expect(appClose).not.toHaveBeenCalled();

      polls = [{ state: "DONE", operation: "delete", doneStudies: 1 }];
      await flush();
      await pressEscape();
      expect(el("bulk-dialog")).toBeNull();
      await pressEscape(); // 窓が無ければ、Esc はアプリに届く
      expect(appClose).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener("keydown", appListener);
    }
  });

  it("確認の窓でキャンセルすれば、実行の要求を送らない", async () => {
    await click("bulk-search-all");
    await click("bulk-check-s000");
    await click("bulk-delete");
    await click("bulk-close");
    expect(sent("/api/dbadmin/bulk/jobs").length).toBe(0);
    expect(changed).toBe(0);
  });
});

describe("bulkView", () => {
  const item = (studyUid: string, r: string[]): BulkItem => ({
    studyUid, patientId: null, patientName: null, studyDate: null, modality: null, instances: 1, sizeBytes: 5, reasons: r,
  });

  it("必ず除く検査は内訳に数えず、変わった検査は除外・コピーのみを含まない", () => {
    const items = [item("a", ["lock", "report"]), item("b", ["report"]), item("c", [])];
    expect(recordReasonCounts(items)).toEqual([{ reason: "report", n: 1 }]);
    const plan = planOf(items, new Set());
    expect(plan.targets.map((i) => i.studyUid)).toEqual(["b", "c"]);
    expect([plan.images, plan.bytes]).toEqual([2, 10]);
    const done = jobStatus({ state: "DONE", copiedOnly: [{ studyUid: "b", reason: "lock", files: 0, message: null }] });
    expect(changedStudyUids(plan, done)).toEqual(["c"]);
    expect(changedStudyUids(plan, { ...done, operation: "copy" })).toEqual([]);
  });
});
