// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n/i18n";
import { AiReviewDialog } from "./AiReviewDialog";

const settings: Record<string, string> = {};
const posted: Record<string, unknown>[] = [];
const result = {
  studyInstanceUid: "1.2", seriesInstanceUid: "1.2.3", sopInstanceUid: "1.2.3.4", kind: "SEG", modality: "SEG",
  seriesDescription: "liver", instanceCount: 1, savedAt: 1, status: "UNREVIEWED", latest: null,
  algorithms: [{ type: "AUTOMATIC", name: "A", version: "1", weightsSha256: null }],
};

let root: Root;
let box: HTMLDivElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  for (const k of Object.keys(settings)) delete settings[k];
  posted.length = 0;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const u = String(url);
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200 });
    if (u.includes("/api/settings")) {
      if (init?.method === "PUT") Object.assign(settings, body);
      return json(settings);
    }
    if (u.includes("/api/ai-reviews")) {
      posted.push(body);
      return json({ id: 1 });
    }
    if (u.includes("/api/ai-results")) return json({ results: [result], notChecked: 2 });
    if (u.includes("/api/ai-models")) return json({ confirmedOnly: false, models: [] });
    if (u.includes("/api/studies")) return json([{ studyInstanceUid: "1.2", patientId: "PHANTOM-01", studyDate: "20260101" }]);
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

const $ = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const click = async (el: HTMLElement | null) => {
  expect(el).not.toBeNull();
  await act(async () => { el!.click(); });
  await settle();
};
const type = async (el: HTMLElement | null, v: string) => {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    set.call(el, v);
    el!.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

describe("AiReviewDialog", () => {
  it("名前が空なら記録せず入力を求め、保存してから記録する。やめたら記録しない", async () => {
    act(() => root.render(<I18nProvider><AiReviewDialog open onClose={() => {}} onOpenImage={() => {}} /></I18nProvider>));
    await settle();
    expect($("ai-review-not-checked")?.textContent).toContain("2");
    expect($("ai-review-row")?.textContent).toContain("PHANTOM-01");
    await click($("ai-review-row"));

    await click($("ai-review-accept"));
    expect($("operator-prompt")).not.toBeNull();
    expect(($("operator-prompt-save") as HTMLButtonElement).disabled).toBe(true);
    await click($("operator-prompt-cancel"));
    expect(posted).toHaveLength(0);

    await click($("ai-review-accept"));
    await type($("operator-prompt-name"), "  ");
    expect(($("operator-prompt-save") as HTMLButtonElement).disabled).toBe(true);
    await type($("operator-prompt-name"), "User A");
    await click($("operator-prompt-save"));
    expect(settings["operator.name"]).toBe("User A");
    expect(posted).toEqual([expect.objectContaining({ decision: "ACCEPTED", seriesInstanceUid: "1.2.3", sopInstanceUid: "1.2.3.4" })]);

    // 名前があれば、次は聞かない
    await click($("ai-review-reject"));
    expect($("operator-prompt")).toBeNull();
    expect(posted.map((p) => p.decision)).toEqual(["ACCEPTED", "REJECTED"]);
  });
});
