// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n/i18n";
import { AiStudyCells } from "./AiStudyCells";
import { FindingsPanel } from "./FindingsPanel";
import { setFindingsUi } from "./findingsUiStore";

const settings: Record<string, string> = {};
const posted: Array<Record<string, unknown>> = [];
let runs: unknown[] = [];

const finding = (id: number, extra: Record<string, unknown> = {}) => ({
  id, runId: 1, findingIndex: id - 1, className: `class-${id}`, probability: 0.5, shape: null, points: null,
  sopInstanceUid: null, frameNumber: null, needsReview: null, note: null, status: "UNREVIEWED", latest: null, ...extra,
});
const run = (findings: unknown[], seriesInstanceUid = "1.2.3") => ({
  id: 1, recordedAt: "2026-01-01T00:00:00Z", modelName: "det", modelVersion: "1", studyInstanceUid: "1.2", seriesInstanceUid, findings,
});

let root: Root;
let box: HTMLDivElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  for (const k of Object.keys(settings)) delete settings[k];
  posted.length = 0;
  runs = [run([finding(1), finding(2)])];
  vi.stubGlobal("AbortController", window.AbortController);
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const u = String(url);
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200 });
    if (u.includes("/api/settings")) return json(settings);
    if (u.includes("/api/ai-reviews")) {
      posted.push(body);
      return json({ id: 1 });
    }
    if (u.includes("/api/ai-findings")) return json(runs);
    if (u.includes("/layout")) return json({ cells: [], axes: null });
    if (u.includes("/api/studies/1.2/series")) return json([{ seriesInstanceUid: "1.2.3", seriesNumber: 2 }]);
    return new Response("{}", { status: 404 });
  });
  box = document.createElement("div");
  document.body.appendChild(box);
  root = createRoot(box);
});
afterEach(() => {
  act(() => root.unmount());
  box.remove();
  vi.unstubAllGlobals();
});

const all = (id: string) => [...document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
const $ = (id: string) => all(id)[0] ?? null;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });
const click = async (el: HTMLElement | null) => {
  expect(el).not.toBeNull();
  await act(async () => { el!.click(); });
  await settle();
};
async function open() {
  act(() => root.render(createElement(I18nProvider, null, createElement(FindingsPanel, {
    studies: [{ studyInstanceUid: "1.2" } as never], tiles: [], onOpenSeries: () => {},
  }))));
  await settle();
  act(() => setFindingsUi({ open: true }));
  await settle();
}

describe("所見リスト", () => {
  it("既定のまま開くと所見が並び、名前が空のままでは記録せず入力を求める", async () => {
    await open();
    expect(all("finding-card")).toHaveLength(2);
    await click(all("finding-card")[0]);
    await click($("finding-accept"));
    expect($("operator-prompt")).not.toBeNull();
    expect(posted).toHaveLength(0);
  });

  it("名前があれば、所見の番号で記録する", async () => {
    settings["operator.name"] = "Tester";
    await open();
    await click(all("finding-card")[1]);
    await click($("finding-reject"));
    expect(posted).toEqual([expect.objectContaining({ findingId: 2, decision: "REJECTED" })]);
  });

  it("元のシリーズが無い所見は、理由を出す", async () => {
    runs = [run([finding(1, { sopInstanceUid: "1.2.9.1" })], "1.2.9")];
    await open();
    expect($("findings-reason")).toBeNull();
    await click(all("finding-card")[0]);
    expect($("findings-reason")).not.toBeNull();
  });

  it("0 件の実行と、実行の記録が無いことを分けて出す", async () => {
    runs = [run([])];
    await open();
    expect($("findings-zero")).not.toBeNull();
    expect($("findings-norun")).toBeNull();
    runs = [];
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await settle();
    expect($("findings-norun")).not.toBeNull();
    expect($("findings-zero")).toBeNull();
  });
});

describe("検査一覧の AI の列", () => {
  const cells = (summary: unknown) => {
    const table = document.createElement("table");
    box.appendChild(table);
    const body = table.appendChild(document.createElement("tbody"));
    const tr = body.appendChild(document.createElement("tr"));
    const r = createRoot(tr);
    act(() => r.render(createElement(I18nProvider, null, createElement(AiStudyCells, { summary: summary as never }))));
    const text = [...tr.querySelectorAll("td")].map((c) => c.textContent);
    act(() => r.unmount());
    return text;
  };

  it("記録の無い検査は —、0 件の検査は 0", () => {
    expect(cells(undefined)).toEqual(["—", "—", "—"]);
    expect(cells({ needsReview: 0, unreviewed: 0, top: null }).slice(0, 2)).toEqual(["0", "0"]);
  });
});
