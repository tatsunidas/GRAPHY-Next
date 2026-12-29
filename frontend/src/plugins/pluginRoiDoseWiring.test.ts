import { describe, expect, it, vi } from "vitest";

vi.mock("@cornerstonejs/core", () => ({ imageLoader: {}, metaData: { get: () => undefined }, utilities: {} }));
vi.mock("../settings/usageFeatures", () => ({ countPluginUsage: vi.fn() }));

import { guardHost } from "./hostEffects";
import { DEMO_MODULES } from "./mockPlugins";
import { launchPlugin } from "./pluginRegistry";
import type { PluginHost, PluginHostSeed, PluginManifest } from "./pluginTypes";

describe("線量・ROI の host API の配線", () => {
  it("プラグインの host に載り、読み取りのツールから呼べる。表は画面の loadVolume を使う", async () => {
    vi.stubGlobal("window", {});
    let host: PluginHost | null = null;
    DEMO_MODULES["wiring-test"] = { activate: (h) => void (host = h) };
    const loadVolume = vi.fn(async () => null);
    try {
      await launchPlugin({ id: "wiring-test", name: "t" } as PluginManifest, { loadVolume } as unknown as PluginHostSeed);
    } finally {
      delete DEMO_MODULES["wiring-test"];
    }
    const guard = guardHost(host!, "read");
    for (const name of ["listRtDoses", "loadRtDose", "computeGamma", "compareRoiValues", "measureRoisAcrossSeries"] as const) {
      expect(typeof guard.host[name], name).toBe("function");
    }
    expect(guard.violated()).toBeNull();
    const rows = await guard.host.measureRoisAcrossSeries({
      frameOfReferenceUid: "f",
      rois: [{ name: "r", shape: "box", center: [0, 0, 0], size: [1, 1, 1] }],
      series: [{ seriesUid: "se" }],
    });
    expect(loadVolume).toHaveBeenCalledWith({ seriesUid: "se" });
    expect(rows[0].reason).toBe("no-geometry");
  });
});
