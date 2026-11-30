// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 検査一覧の「非表示・表示に戻す・削除」の DOM の煙テスト。本体の API は fetch の偽物で渡し、
// 一覧は MainScreen と同じ渡し方（読み直しのキーと「非表示も表示」の状態を親が持つ）で開く。
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n/i18n";
import type { StudyFilters } from "../api";
import { StudyList } from "../StudyList";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let stored: string[];
let hidden: Set<string>;
let failDelete: Set<string>;
/** 事前チェックで返す保護の理由（検査ごと）。 */
let protectedBy: Record<string, string[]>;
let job: Record<string, unknown>;
let pending: string[];
let calls: { method: string; path: string; body?: unknown }[];

const study = (uid: string) => ({
  studyInstanceUid: uid, patientId: `ID-${uid}`, patientName: `Name-${uid}`, studyDate: "20261129",
  studyDescription: `desc-${uid}`, modality: "CT", numberOfInstances: 1,
});
const json = (body: unknown, code = 200) =>
  new Response(JSON.stringify(body), { status: code, headers: { "content-type": "application/json" } });

function fakeHost(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input), "http://x");
  const method = init?.method ?? "GET";
  const body = init?.body ? JSON.parse(String(init.body)) : undefined;
  calls.push({ method, path: url.pathname + url.search, body });
  if (url.pathname === "/api/studies" && method === "GET") {
    const named = url.searchParams.get("studyInstanceUid")?.split(",");
    const list = stored.filter((u) =>
      named ? named.includes(u) : !(url.searchParams.get("excludeHidden") === "true" && hidden.has(u)));
    return Promise.resolve(json(list.map(study)));
  }
  if (url.pathname === "/api/dbadmin/hidden") {
    if (method === "POST") {
      const b = body as { studyUids: string[]; hidden: boolean };
      b.studyUids.forEach((u) => (b.hidden ? hidden.add(u) : hidden.delete(u)));
    }
    return Promise.resolve(json([...hidden]));
  }
  if (url.pathname === "/api/dbadmin/bulk/preflight") {
    const b = body as { operation: string; studyUids: string[] };
    pending = b.studyUids;
    return Promise.resolve(json({
      previewId: "p1", operation: b.operation, deleteFiles: true, cacheMode: false,
      items: b.studyUids.map((u) => ({ studyUid: u, patientId: `ID-${u}`, patientName: `Name-${u}`, studyDate: "20261129",
        modality: "CT", instances: 1, sizeBytes: 10, reasons: protectedBy[u] ?? [] })),
    }));
  }
  if (url.pathname === "/api/dbadmin/bulk/jobs" && method === "POST") {
    const targets = pending.filter((u) => !(protectedBy[u] ?? []).some((r) => r === "lock" || r === "inUse"));
    const failed = targets.filter((u) => failDelete.has(u));
    const done = targets.filter((u) => !failDelete.has(u));
    stored = stored.filter((u) => !done.includes(u));
    done.forEach((u) => hidden.delete(u));
    job = {
      jobId: "j1", operation: "delete", state: "DONE", phase: "deleting", total: targets.length, processed: targets.length,
      targetStudies: targets.length, doneStudies: done.length, error: null, copiedOnly: [],
      failed: failed.map((u) => ({ studyUid: u, reason: "files-not-deleted", files: 3, message: null })),
      skipped: pending.filter((u) => !targets.includes(u)).map((u) => ({ studyUid: u, reason: protectedBy[u][0], files: 0, message: null })),
    };
    return Promise.resolve(json(job));
  }
  if (url.pathname === "/api/albums" || url.pathname === "/api/reports/study-counts") return Promise.resolve(json([]));
  if (url.pathname === "/api/settings") return Promise.resolve(json({ "data.confirmBeforeDelete": "false" }));
  return Promise.resolve(json({ message: "unexpected " + url.pathname }, 404));
}

let host: HTMLElement;
let root: Root;
let selectedLog: (string | null)[];

function Harness({ filters, mode }: { filters: StudyFilters; mode: "standalone" | "web" }) {
  const [reloadKey, setReloadKey] = useState(0);
  const [showHidden, setShowHidden] = useState(false);
  return createElement(StudyList, {
    filters, reloadKey, mode, showHidden, onShowHiddenChange: setShowHidden,
    onSelectStudy: (s) => { selectedLog.push(s?.studyInstanceUid ?? null); },
    onStudiesChanged: () => setReloadKey((k) => k + 1),
  });
}

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 40)); });
const render = async (filters: StudyFilters = {}, mode: "standalone" | "web" = "standalone") => {
  await act(async () => {
    root.render(createElement(I18nProvider, null, createElement(Harness, { filters, mode })));
  });
  await flush();
};
const el = <T extends HTMLElement = HTMLElement>(id: string) => host.querySelector<T>(`[data-testid="${id}"]`);
const click = async (id: string) => {
  const target = el(id);
  expect(target, id).not.toBeNull(); // 押す相手が無いまま素通りしない
  await act(async () => { target!.click(); });
  await flush();
};
const rows = () => stored.filter((u) => el(`study-row-${u}`));
/** 削除を実行した要求（事前チェックは含まない）。 */
const deletes = () => calls.filter((c) => c.method === "DELETE" || (c.method === "POST" && c.path === "/api/dbadmin/bulk/jobs"));

beforeEach(() => {
  stored = ["a", "b", "c"];
  hidden = new Set();
  failDelete = new Set();
  protectedBy = {};
  calls = [];
  selectedLog = [];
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

describe("検査一覧の非表示と削除", () => {
  it("チェックした検査を非表示にすると一覧から消え、切り替えで印付きで出て、表示に戻せる", async () => {
    await render();
    expect(rows()).toEqual(["a", "b", "c"]);
    expect(el("study-actions-bar")).toBeNull();
    expect(el("study-show-hidden")).toBeNull();

    await click("study-check-a");
    await click("study-check-b");
    expect(el("study-unhide")).toBeNull(); // 非表示の検査を選んでいない
    await click("study-hide");

    const posts = calls.filter((c) => c.method === "POST");
    expect(posts.map((c) => c.body)).toEqual([{ studyUids: ["a", "b"], hidden: true }]);
    expect(rows()).toEqual(["c"]);
    expect(el("study-actions-result")?.textContent).toBe("Hidden studies: 2");

    await click("study-show-hidden");
    expect(rows()).toEqual(["a", "b", "c"]);
    expect(el("study-row-a")?.getAttribute("data-hidden")).toBe("true");
    expect(el("study-row-c")?.getAttribute("data-hidden")).toBeNull();
    expect(host.querySelectorAll('[data-testid="study-hidden-badge"]').length).toBe(2);

    await click("study-check-a");
    expect(el("study-hide")).toBeNull(); // 選んだのは非表示の検査だけ
    await click("study-unhide");
    expect(el("study-row-a")?.getAttribute("data-hidden")).toBeNull();
    expect([...hidden]).toEqual(["b"]);
    expect(deletes()).toEqual([]);
  });

  it("既定の検索の一覧は非表示の検査を出さず、UID を名指しした一覧は印付きで出す", async () => {
    hidden = new Set(["b"]);
    await render();
    expect(rows()).toEqual(["a", "c"]);

    await render({ studyInstanceUid: "a,b" });
    expect(rows()).toEqual(["a", "b"]);
    expect(el("study-row-b")?.getAttribute("data-hidden")).toBe("true");
    expect(el("study-show-hidden")).toBeNull();
  });

  it("削除は確認してから。確認を省く設定でも出る。キャンセルでは何も消さない", async () => {
    await render();
    await act(async () => { el("study-row-a")!.click(); });
    await flush();
    await click("study-check-a");
    await click("study-check-b");
    await click("study-delete");

    expect(el("bulk-summary")?.textContent).toBe("Selected: 2. To be processed: 2");
    expect(el("bulk-targets")?.textContent).toContain("Name-a");
    expect(el("bulk-targets")?.textContent).toContain("Name-b");
    expect(el("bulk-targets")?.textContent).not.toContain("Name-c");
    await click("bulk-close");
    expect(deletes()).toEqual([]);
    expect(el("bulk-dialog")).toBeNull();
    expect(rows()).toEqual(["a", "b", "c"]);

    await click("study-delete");
    await click("bulk-run");
    expect(deletes().map((c) => c.body)).toEqual([{ previewId: "p1", excludeReasons: [], targetFolder: null }]);
    expect(el("bulk-result")?.textContent).toContain("Studies deleted: 2");
    expect(rows()).toEqual(["c"]); // 結果の窓を開いたまま、一覧は読み直される
    expect(selectedLog[selectedLog.length - 1]).toBeNull(); // 消した検査を選んだままにしない
    await click("bulk-close");
    expect(el("bulk-dialog")).toBeNull();
  });

  it("ロック中の検査は処理する数に入らず、消せなかった検査は理由つきで示す", async () => {
    protectedBy = { a: ["lock"] };
    failDelete = new Set(["b"]);
    await render();
    await click("study-check-all");
    await click("study-delete");

    expect(el("bulk-summary")?.textContent).toBe("Selected: 3. To be processed: 2");
    expect(el("bulk-forced")?.textContent).toContain("Name-a");
    expect(el("bulk-run")?.textContent).toBe("Delete (2)");
    await click("bulk-run");

    expect(rows()).toEqual(["a", "b"]);
    expect(el("bulk-result")?.textContent).toContain("Studies deleted: 1");
    expect(el("bulk-result-failed")?.textContent).toContain("Name-b");
    expect(el("bulk-result-failed")?.textContent).toContain("3 image files could not be deleted");
    expect(el("bulk-result-skipped")?.textContent).toContain("Name-a");
  });

  it("全部がロック中なら、削除を実行できない", async () => {
    protectedBy = { a: ["lock"] };
    await render();
    await click("study-check-a");
    await click("study-delete");
    expect(el<HTMLButtonElement>("bulk-run")?.disabled).toBe(true);
  });

  it("web モードでは、削除・非表示を出さず、非表示も問い合わせない", async () => {
    await render({}, "web");
    await click("study-check-a");
    expect(el("study-actions-bar")).toBeNull();
    expect(calls.some((c) => c.path.startsWith("/api/dbadmin/hidden"))).toBe(false);
    expect(calls.some((c) => c.path.includes("excludeHidden"))).toBe(false);
  });
});
