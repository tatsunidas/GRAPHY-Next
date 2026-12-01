// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 患者検索の一致の方式（部分・前方・完全）: 検索の条件に乗ること、PC への記憶、保存検索、Web モード。
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n/i18n";
import type { StudyFilters } from "../api";
import { parsePatientMatch, PATIENT_MATCH_STORAGE_KEY, withPatientMatch } from "../patientMatch";
import { buildSavedSearch, extractSavedSearches, sameFilters } from "./savedSearch";
import { SearchPanel } from "./SearchPanel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let settings: Record<string, string>;
let searches: StudyFilters[];
let host: HTMLElement;
let root: Root;

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
const flush = (ms = 320) => act(async () => { await new Promise((r) => setTimeout(r, ms)); }); // 自動検索は 250ms 後
const el = <T extends HTMLElement>(id: string) => host.querySelector<T>(`[data-testid="${id}"]`);
const type = async (id: string, value: string) => {
  const box = el<HTMLInputElement>(id)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box, value);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await flush();
};
const choose = async (id: string, value: string) => {
  const select = el<HTMLSelectElement>(id)!;
  expect(select, id).not.toBeNull();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, value);
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await flush();
};
const last = () => searches[searches.length - 1];
const mount = async (matchSupported = true) => {
  await act(async () => {
    root.render(createElement(I18nProvider, null,
      createElement(SearchPanel, { onSearch: (f: StudyFilters) => searches.push(f), matchSupported })));
  });
  await flush();
};
const remount = async (matchSupported = true) => {
  await act(async () => root.unmount());
  root = createRoot(host);
  await mount(matchSupported);
};

beforeEach(() => {
  localStorage.clear();
  settings = {};
  searches = [];
  vi.stubGlobal("fetch", (_i: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method && init.method !== "GET") Object.assign(settings, JSON.parse(String(init.body)));
    return Promise.resolve(json(settings));
  });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("検索パネルの一致の方式", () => {
  it("初期値は部分一致で、条件には何も足さない。ID と氏名で別々に選べる", async () => {
    await mount();
    await type("search-patientid-input", "P1");
    expect(last().patientId).toBe("P1");
    expect(last().patientIdMatch).toBeUndefined();

    await choose("search-patientid-match", "exact");
    await type("search-patientname-input", "Yama");
    expect([last().patientIdMatch, last().patientNameMatch]).toEqual(["exact", undefined]);
    await choose("search-patientname-match", "prefix");
    expect([last().patientIdMatch, last().patientNameMatch]).toEqual(["exact", "prefix"]);
  });

  it("選んだ方式はこの PC に記憶し、「クリア」では変えない", async () => {
    await mount();
    await choose("search-patientid-match", "prefix");
    expect(parsePatientMatch(localStorage.getItem(PATIENT_MATCH_STORAGE_KEY))).toEqual({ id: "prefix", name: "contains" });
    const clear = [...host.querySelectorAll("button")].find((b) => b.textContent === "Clear")!;
    await act(async () => { clear.click(); });
    expect(el<HTMLSelectElement>("search-patientid-match")!.value).toBe("prefix");

    await remount();
    expect(el<HTMLSelectElement>("search-patientid-match")!.value).toBe("prefix");
  });

  it("保存検索は方式も戻す。方式の無い以前の保存検索は部分一致になる。呼び出しは記憶を書き換えない", async () => {
    const now = new Date(2026, 10, 30);
    const exact = buildSavedSearch("exact", "absolute", { patientId: "P1", patientIdMatch: "exact" }, now, "a");
    const old = { v: 1, name: "old", dateMode: "absolute", filters: { patientId: "P1" }, savedAt: "" };
    if (!exact.ok) throw new Error("保存の組み立てに失敗");
    settings = { [exact.key]: exact.value, "search.saved.b": JSON.stringify(old) };
    await mount();

    await choose("saved-search-select", "a");
    expect(el<HTMLSelectElement>("search-patientid-match")!.value).toBe("exact");
    expect(last().patientIdMatch).toBe("exact");
    expect(el<HTMLSelectElement>("saved-search-select")!.value).toBe("a"); // 食い違いで選択が外れない

    await choose("saved-search-select", "b");
    expect(el<HTMLSelectElement>("search-patientid-match")!.value).toBe("contains");
    expect(last().patientIdMatch).toBeUndefined();
    expect(localStorage.getItem(PATIENT_MATCH_STORAGE_KEY)).toBeNull();
  });

  it("Web モードでは選択を出さず、記憶があっても方式を送らない", async () => {
    localStorage.setItem(PATIENT_MATCH_STORAGE_KEY, JSON.stringify({ id: "prefix", name: "exact" }));
    await mount(false);
    expect(el("search-patientid-match")).toBeNull();
    await type("search-patientid-input", "P1");
    expect(last().patientIdMatch).toBeUndefined();
  });
});

describe("方式の純関数", () => {
  it("入力の無い欄と部分一致は条件に足さず、残っていた方式は落とす", () => {
    expect(withPatientMatch({ modality: "CT", patientIdMatch: "exact" }, { id: "exact", name: "prefix" })).toEqual({ modality: "CT" });
    expect(withPatientMatch({ patientId: "a", patientName: "b" }, { id: "contains", name: "exact" }))
      .toEqual({ patientId: "a", patientName: "b", patientNameMatch: "exact" });
  });
  it("壊れた記憶・知らない値は部分一致", () => {
    expect(parsePatientMatch("{")).toEqual({ id: "contains", name: "contains" });
    expect(parsePatientMatch('{"id":"regex","name":"exact"}')).toEqual({ id: "contains", name: "exact" });
  });
  it("方式だけが違う条件は、別の条件", () => {
    expect(sameFilters({ patientId: "a" }, { patientId: "a", patientIdMatch: "exact" })).toBe(false);
    expect(extractSavedSearches({}).items).toEqual([]);
  });
});
