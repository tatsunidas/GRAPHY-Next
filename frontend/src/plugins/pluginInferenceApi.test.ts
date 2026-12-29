/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { pluginInferenceApi } from "./pluginInferenceApi";
import type { PluginManifest } from "./pluginTypes";

const bridge = { computeConfirm: vi.fn() };
vi.mock("../desktopBridge", () => ({ desktop: () => bridge }));

const manifest = (permissions: string[]) => ({ id: "p", name: "P", version: "1", permissions }) as unknown as PluginManifest;
const grid = { dims: [2, 1, 1], spacing: [1, 1, 1], ipp: [0, 0, 0], iop: [1, 0, 0, 0, 1, 0], sliceStep: [0, 0, 1] };
const calls: string[] = [];
const json = (o: unknown) => new Response(JSON.stringify(o), { headers: { "Content-Type": "application/json" } });

function stubFetch(maskBytes: number[]) {
  vi.stubGlobal("window", {});
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? "GET"} ${url.replace(/^.*\/sessions/, "")}`);
    if (url.endsWith("/sessions")) return json({ requestId: "inf_1" });
    if (url.endsWith("/open")) return json({ sessionId: "inf_1", interactions: ["point"], models: [], grid, sliceSopUids: ["s"] });
    if (url.endsWith("/point")) {
      return json({ changed: true, foreground: 1, serverJson: "", model: "m", version: "1", results: [{ id: "mask", kind: "mask", dtype: "uint8", labels: [] }] });
    }
    if (url.endsWith("/results/mask")) return new Response(new Uint8Array(maskBytes));
    return json({ ok: true });
  });
}

afterEach(() => {
  calls.length = 0;
  vi.unstubAllGlobals();
  bridge.computeConfirm.mockReset();
});

const series = { studyUid: "1", seriesUid: "2" };

describe("host.inference", () => {
  it("同意のあとに開き、結果を型付き配列で返す。元画像の対応はプラグインに渡さない", async () => {
    stubFetch([0, 1]);
    bridge.computeConfirm.mockResolvedValue({ ok: true, approved: true });
    const api = pluginInferenceApi(manifest(["remote-compute"]));
    const o = await api.open({ serverId: "a", series });
    expect(o.ok && !("sliceSopUids" in o)).toBe(true);
    const r = await api.addPoint("inf_1", { lps: [0, 0, 0] });
    expect(r.ok && Array.from(r.results[0].data)).toEqual([0, 1]);
    expect(api.toAnnotations("inf_1", { points: [{ lps: [0, 0, 0] }] })).toMatchObject({ ok: true });
    await api.close("inf_1");
    expect(await api.addPoint("inf_1", { lps: [0, 0, 0] })).toMatchObject({ ok: false, error: "unknown-session" });
  });

  it("同意が無ければ開かない", async () => {
    stubFetch([0, 1]);
    bridge.computeConfirm.mockResolvedValue({ ok: true, approved: false });
    const o = await pluginInferenceApi(manifest(["remote-compute"])).open({ serverId: "a", series });
    expect(o).toMatchObject({ ok: false, cancelled: true });
    expect(calls.some((c) => c.endsWith("/open"))).toBe(false);
  });

  it("権限が無ければ何も呼ばない・大きさの違う結果は返さない", async () => {
    stubFetch([0]);
    expect(await pluginInferenceApi(manifest([])).open({ serverId: "a", series })).toMatchObject({ error: "permission-denied" });
    expect(calls).toEqual([]);
    bridge.computeConfirm.mockResolvedValue({ ok: true, approved: true });
    const api = pluginInferenceApi(manifest(["remote-compute"]));
    await api.open({ serverId: "a", series });
    expect(await api.addPoint("inf_1", { lps: [0, 0, 0] })).toMatchObject({ ok: false, error: "bad-grid" });
    await api.close("inf_1");
  });
});
