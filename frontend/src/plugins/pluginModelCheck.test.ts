/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { runComputeJob } from "./pluginComputeApi";
import { pluginInferenceApi } from "./pluginInferenceApi";
import { checkPluginModel } from "./pluginModelCheck";
import type { PluginManifest } from "./pluginTypes";

const bridge = { computeConfirm: vi.fn(), computeEndpointsGet: vi.fn(), computeEnsureDefault: vi.fn() };
vi.mock("../desktopBridge", () => ({ desktop: () => bridge }));

const m = { id: "p", name: "Detector", version: "1", permissions: ["remote-compute"] } as unknown as PluginManifest;
const model = { modelId: "det", version: "1" };
const series = { studyUid: "1", seriesUid: "2" };
const calls: string[] = [];
const json = (o: unknown, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json" } });
const blocked = () => document.querySelector('[data-testid="model-blocked"]');

function stubFetch(allowed: boolean) {
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? "GET"} ${url.replace(/\?.*$/, "")}`);
    if (url.includes("/check?")) return json({ allowed, registered: true, status: allowed ? "CONFIRMED" : "UNCONFIRMED", confirmedOnly: true });
    if (url.endsWith("/api/ai-models")) return json({ models: [{ pluginId: "p", modelId: "det", version: "1", name: "det-net" }] });
    return json({ ok: false, error: "model-not-confirmed", model: { name: "det-net", version: "1", status: "UNCONFIRMED" } }, 422);
  });
}

afterEach(() => {
  calls.length = 0;
  blocked()?.remove();
  vi.unstubAllGlobals();
  Object.values(bridge).forEach((f) => f.mockReset());
});

describe("モデルの申告", () => {
  it("models.check は台帳の状態を返し、形のおかしい申告は聞かずに断る", async () => {
    stubFetch(true);
    expect(await checkPluginModel(m, model)).toMatchObject({ ok: true, allowed: true, status: "CONFIRMED" });
    expect(await checkPluginModel(m, { modelId: "det", version: "" })).toEqual({ ok: false, error: "bad-model" });
    expect(calls).toEqual(["GET /api/ai-models/check"]);
  });

  it("runJob: 未確認なら行き先も画像も用意せず、本体の窓を出す", async () => {
    stubFetch(false);
    const r = await runComputeJob(m, { script: "print(1)", inputs: [series], model });
    expect(r).toEqual({ ok: false, error: "model-not-confirmed" });
    expect(calls).toEqual(["GET /api/ai-models/check", "GET /api/ai-models"]);
    expect(bridge.computeEnsureDefault).not.toHaveBeenCalled();
    expect(blocked()?.textContent).toContain("Detector");
    expect(blocked()?.textContent).toContain("det-net");
  });

  it("inference.open: backend が断ったら同意の窓を出さず、本体の窓を出す", async () => {
    stubFetch(false);
    const r = await pluginInferenceApi(m).open({ serverId: "a", series, model });
    expect(r).toMatchObject({ ok: false, error: "model-not-confirmed" });
    expect(bridge.computeConfirm).not.toHaveBeenCalled();
    expect(blocked()?.textContent).toContain("det-net");
    (blocked()!.querySelector("button") as HTMLButtonElement).click();
    expect(blocked()).toBeNull();
  });
});
