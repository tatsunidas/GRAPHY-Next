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
  const del = /^\/api\/studies\/([^/]+)$/.exec(url.pathname);
  if (del && method === "DELETE") {
    const uid = decodeURIComponent(del[1]);
    if (failDelete.has(uid)) return Promise.resolve(json({ message: "disk-error-for-test" }, 500));
    stored = stored.filter((u) => u !== uid);
    hidden.delete(uid);
    return Promise.resolve(json({ deletedInstances: 1 }));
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
const deletes = () => calls.filter((c) => c.method === "DELETE");

beforeEach(() => {
  stored = ["a", "b", "c"];
  hidden = new Set();
  failDelete = new Set();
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

    expect(el("study-delete-message")?.textContent).toBe("Delete the selected studies (2)?");
    expect(el("study-delete-dialog")?.textContent).toContain("Name-a");
    expect(el("study-delete-dialog")?.textContent).toContain("Name-b");
    expect(el("study-delete-dialog")?.textContent).not.toContain("Name-c");
    await click("study-delete-cancel");
    expect(deletes()).toEqual([]);
    expect(rows()).toEqual(["a", "b", "c"]);

    await click("study-delete");
    await click("study-delete-confirm");
    expect(deletes().map((c) => c.path)).toEqual(["/api/studies/a", "/api/studies/b"]);
    expect(el("study-delete-dialog")).toBeNull();
    expect(rows()).toEqual(["c"]);
    expect(el("study-actions-result")?.textContent).toBe("Deleted studies: 2");
    expect(selectedLog[selectedLog.length - 1]).toBeNull(); // 消した検査を選んだままにしない
  });

  it("一部が失敗したら、成功と失敗の件数と理由を出し、失敗した検査は残る", async () => {
    failDelete = new Set(["b"]);
    await render();
    await click("study-check-all");
    await click("study-delete");
    await click("study-delete-confirm");

    expect(deletes().length).toBe(3);
    expect(rows()).toEqual(["b"]);
    const text = el("study-actions-result")!.textContent!;
    expect(text.startsWith("Deleted: 2. Could not delete: 1.")).toBe(true);
    expect(text).toContain("Name-b: ");
    expect(text).toContain("disk-error-for-test");
  });

  it("web モードでは、削除・非表示を出さず、非表示も問い合わせない", async () => {
    await render({}, "web");
    await click("study-check-a");
    expect(el("study-actions-bar")).toBeNull();
    expect(calls.some((c) => c.path.startsWith("/api/dbadmin/hidden"))).toBe(false);
    expect(calls.some((c) => c.path.includes("excludeHidden"))).toBe(false);
  });
});
