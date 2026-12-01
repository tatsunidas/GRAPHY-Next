import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: string[] = [];
vi.mock("../viewer/cornerstoneSetup", () => ({ ensureCornerstoneInitialized: vi.fn(async () => { calls.push("init"); }) }));
vi.mock("./pluginVolumeApi", () => ({
  loadPluginVolume: vi.fn(async (mode: string, resolver: (u: string) => unknown, ref: { seriesUid: string; studyUid?: string }) => {
    calls.push(`load:${mode}:${ref.studyUid}:${ref.seriesUid}:${String(resolver(ref.seriesUid))}`);
    return { ok: true };
  }),
  estimatePluginVolume: vi.fn(async () => { calls.push("estimate"); return { dims: [1, 1, 1], bytes: 1, spatial: true }; }),
}));

import { mainScreenVolumeApi } from "./pluginMainVolumeApi";

describe("メイン画面のプラグインのボリューム読み込み", () => {
  beforeEach(() => { calls.length = 0; });

  it("cornerstone を初期化してから、2D ビューアと同じ読み込みを呼ぶ（タイルからの解決はしない）", async () => {
    const api = mainScreenVolumeApi("standalone");
    await api.loadVolume({ seriesUid: "se", studyUid: "st" });
    expect(calls).toEqual(["init", "load:standalone:st:se:undefined"]);
    calls.length = 0;
    await api.estimateVolume({ seriesUid: "se", studyUid: "st" });
    expect(calls).toEqual(["init", "estimate"]);
  });

  it("中心線の抽出も渡す（2D ビューアと同じ関数）", async () => {
    const { extractCenterline } = await import("./pluginCenterlineApi");
    expect(mainScreenVolumeApi("standalone").extractCenterline).toBe(extractCenterline);
  });

  it("studyUid の無い要求は null（読み込みも初期化もしない）", async () => {
    const api = mainScreenVolumeApi("standalone");
    expect(await api.loadVolume({ seriesUid: "se" })).toBeNull();
    expect(await api.estimateVolume({ seriesUid: "se" })).toBeNull();
    expect(calls).toEqual([]);
  });
});
