// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 自動化（レシピ）パネルの DOM の煙テスト。API は偽物で、形は契約（/api/recipes）の実際の応答に合わせる。
// 既定のまま通す経路: 追加 → 名前と宛先だけ入れて保存（確認を省くは既定オフ）→ 実行 → 一覧を確認 → 実行 → 完了。
import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n/i18n";
import { HttpError } from "../http";
import type { Recipe, RecipePreview, RunStatus } from "./recipeView";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const api = vi.hoisted(() => ({
  fetchRecipes: vi.fn(),
  saveRecipes: vi.fn(),
  previewRecipe: vi.fn(),
  runRecipe: vi.fn(),
  fetchRecipeRun: vi.fn(),
  cancelRecipeRun: vi.fn(),
  fetchRemoteAes: vi.fn(),
}));
vi.mock("./recipeApi", () => ({
  fetchRecipes: api.fetchRecipes,
  saveRecipes: api.saveRecipes,
  previewRecipe: api.previewRecipe,
  runRecipe: api.runRecipe,
  fetchRecipeRun: api.fetchRecipeRun,
  cancelRecipeRun: api.cancelRecipeRun,
}));
vi.mock("../api", () => ({ fetchRemoteAes: api.fetchRemoteAes }));

import { RecipePanel } from "./RecipePanel";

let host: HTMLElement;
let root: Root;
const q = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const all = (id: string) => [...host.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];

async function flush() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}
async function mount() {
  await act(async () => {
    root.render(createElement(I18nProvider, null, createElement(RecipePanel)));
  });
  await flush();
}
async function click(id: string) {
  await act(async () => {
    q(id)!.click();
  });
  await flush();
}
async function setValue(id: string, v: string) {
  const el = q(id) as HTMLInputElement | HTMLSelectElement;
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, v);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
}

const AES = [
  { aeTitle: "PACS", host: "10.0.0.1", port: 104, tls: false },
  { aeTitle: "VIEWER", host: "10.0.0.2", port: 11112, tls: false },
];
const PREVIEW: RecipePreview = {
  total: 2,
  studies: [
    { studyUid: "1.2.3", patientName: "YAMADA^TARO", patientId: "P1", studyDate: "20261214", modalities: ["CT"], instances: 120 },
    { studyUid: "1.2.4", patientName: "SATO^HANAKO", patientId: "P2", studyDate: "20261214", modalities: ["MR"], instances: null },
  ],
};
const status = (state: RunStatus["state"], o: Partial<RunStatus> = {}): RunStatus => ({ runId: "r1", state, total: 2, retrieved: 0, sent: 0, failed: 0, error: null, ...o });

beforeEach(() => {
  Object.values(api).forEach((f) => f.mockReset());
  api.fetchRemoteAes.mockResolvedValue(AES);
  api.fetchRecipes.mockResolvedValue([]);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("RecipePanel", () => {
  it("既定のまま: 追加 → 保存 → 実行 → 一覧確認 → 完了", async () => {
    let saved: Recipe[] = [];
    api.saveRecipes.mockImplementation(async (l: Recipe[]) => (saved = l.map((r) => ({ ...r, id: r.id || "rcp_0123456789abcdef" }))));
    api.previewRecipe.mockResolvedValue(PREVIEW);
    api.runRecipe.mockResolvedValue(status("RUNNING"));
    api.fetchRecipeRun.mockResolvedValue(status("DONE", { retrieved: 2, sent: 2 }));

    await mount();
    expect(q("recipe-empty")).not.toBeNull();
    await click("recipe-add");
    expect((q("recipe-save") as HTMLButtonElement).disabled).toBe(true); // 空のままは保存できない
    await setValue("recipe-name", "朝の取り寄せ");
    await setValue("recipe-source", "PACS");
    // 取り寄せ元に選んだ AE は、送り先で選べない
    const destOpts = [...(q("recipe-dest") as HTMLSelectElement).options];
    expect(destOpts.find((o) => o.value === "PACS")!.disabled).toBe(true);
    await setValue("recipe-dest", "VIEWER");
    expect((q("recipe-skip") as HTMLInputElement).checked).toBe(false);
    expect(q("recipe-skip-warn")).toBeNull();
    await click("recipe-save");
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ name: "朝の取り寄せ", sourceAet: "PACS", destAet: "VIEWER", skipMcpConfirm: false, modality: null, dateRange: { kind: "today" } });
    expect(q("recipe-form")).toBeNull();

    await click("recipe-run-rcp_0123456789abcdef");
    expect(api.previewRecipe).toHaveBeenCalledWith("rcp_0123456789abcdef");
    expect(api.runRecipe).not.toHaveBeenCalled(); // 一覧を見せる前は動かない
    expect(all("recipe-preview-row")).toHaveLength(2);
    expect(q("recipe-preview-total")!.textContent).toContain("2");

    await click("recipe-preview-start");
    expect(api.runRecipe).toHaveBeenCalledWith("rcp_0123456789abcdef", ["1.2.3", "1.2.4"]);
    expect(q("recipe-run-status")!.getAttribute("data-state")).toBe("RUNNING");
    await act(async () => {
      await new Promise((r) => setTimeout(r, 1700));
    });
    expect(q("recipe-run-status")!.getAttribute("data-state")).toBe("DONE");
    expect(q("recipe-cancel")).toBeNull();
  });

  it("確認を省くは、理由のチェックが無いと保存できない", async () => {
    api.saveRecipes.mockImplementation(async (l: Recipe[]) => l);
    await mount();
    await click("recipe-add");
    await setValue("recipe-name", "x");
    await setValue("recipe-source", "PACS");
    await setValue("recipe-dest", "VIEWER");
    await click("recipe-skip");
    expect(q("recipe-skip-warn")).not.toBeNull();
    expect((q("recipe-save") as HTMLButtonElement).disabled).toBe(true);
    await click("recipe-skip-ack");
    expect((q("recipe-save") as HTMLButtonElement).disabled).toBe(false);
    await click("recipe-skip"); // 外すと警告も消える
    expect(q("recipe-skip-warn")).toBeNull();
  });

  it("実行中は［中止］が出て、押すと cancel を呼ぶ。409 busy・too-many は文言で出る", async () => {
    const r: Recipe = { id: "rcp_a", name: "A", sourceAet: "PACS", destAet: "VIEWER", modality: "CT", dateRange: { kind: "pastDays", days: 3 }, skipMcpConfirm: true };
    api.fetchRecipes.mockResolvedValue([r]);
    api.previewRecipe.mockRejectedValueOnce(new HttpError("x", 409, { error: "too-many" })).mockResolvedValue(PREVIEW);
    api.runRecipe.mockResolvedValue(status("RUNNING"));
    api.cancelRecipeRun.mockResolvedValue(status("CANCELLED", { retrieved: 1 }));
    await mount();
    expect(q("recipe-skip-flag-rcp_a")).not.toBeNull();
    await click("recipe-run-rcp_a");
    expect(q("recipe-msg")!.textContent).toContain("20");
    expect(q("recipe-preview")).toBeNull();
    await click("recipe-run-rcp_a");
    await click("recipe-preview-start");
    await click("recipe-cancel");
    expect(api.cancelRecipeRun).toHaveBeenCalledWith("r1");
    expect(q("recipe-run-status")!.getAttribute("data-state")).toBe("CANCELLED");
  });

  it("web（一覧が取れない）では使えない旨だけ出す", async () => {
    api.fetchRecipes.mockRejectedValue(new HttpError("nf", 404));
    await mount();
    expect(q("recipe-panel")).toBeNull();
    expect(host.textContent).toContain("standalone");
  });
});
