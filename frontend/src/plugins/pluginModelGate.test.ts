/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it, vi } from "vitest";
import type { Ledger, LedgerModel } from "../aireview/api";
import { callPluginService, listPluginServices, type PluginCallDeps } from "./pluginCallCore";
import type { PluginManifest } from "./pluginTypes";

const caller = {
  id: "c", name: "Caller", version: "1.0.0", permissions: ["plugin-call"], requires: { "segmentation.x": ">=1.0 <2.0" },
} as PluginManifest;
const provider = (models?: PluginManifest["models"]) => ({
  id: "p", name: "Provider", version: "1.0.0", callableBy: ["c"], models,
  services: [{ name: "run", capability: "segmentation.x", contract: "1.0", effect: "read", description: "d", parameters: { type: "object", properties: {} } }],
}) as PluginManifest;
const model = (over: Partial<LedgerModel>) =>
  ({ pluginId: "p", modelId: "m", name: "M", version: "1", capabilities: ["segmentation.x"], status: "UNCONFIRMED", selectable: false, ...over }) as LedgerModel;

function deps(manifest: PluginManifest, ledger: Ledger | Error) {
  const load = vi.fn(async () => () => ({ done: true }));
  const d: PluginCallDeps = {
    manifests: async () => [manifest],
    load,
    confirm: async () => true,
    message: (code) => code,
    modelLedger: async () => {
      if (ledger instanceof Error) throw ledger;
      return ledger;
    },
  };
  return { d, load };
}
const declared = [{ id: "m", name: "M", version: "1" }];

describe("モデルの確認と host API", () => {
  it("「確認済みだけ使う」がオンで未確認なら、理由つきで使えず、呼んでも相手を読み込まない", async () => {
    const { d, load } = deps(provider(declared), { confirmedOnly: true, models: [model({})] });
    const [item] = await listPluginServices(d, caller);
    expect(item).toMatchObject({ compatible: false, reason: "model-not-confirmed", models: [{ modelId: "m", status: "UNCONFIRMED", selectable: false }] });
    expect(await callPluginService(d, caller, ["c"], "p", "run", {})).toMatchObject({ ok: false, error: "model-not-confirmed" });
    expect(load).not.toHaveBeenCalled();
  });

  it.each([
    ["確認済み", { confirmedOnly: true, models: [model({ status: "CONFIRMED", selectable: true })] }],
    ["設定がオフ", { confirmedOnly: false, models: [model({ selectable: true })] }],
    ["別の能力のモデル", { confirmedOnly: true, models: [model({ capabilities: ["other"] })] }],
  ] as const)("使える: %s", async (_n, ledger) => {
    const { d } = deps(provider(declared), ledger as unknown as Ledger);
    expect((await listPluginServices(d, caller))[0].compatible).toBe(true);
    expect((await callPluginService(d, caller, ["c"], "p", "run", {})).ok).toBe(true);
  });

  it("モデルを申告していない提供側は、台帳を引かず今までどおり", async () => {
    const { d } = deps(provider(undefined), new Error("down"));
    const [item] = await listPluginServices(d, caller);
    expect(item.compatible).toBe(true);
    expect("models" in item).toBe(false);
  });

  it("台帳を読めないときは、申告のある提供側を使えると言わない", async () => {
    const { d, load } = deps(provider(declared), new Error("down"));
    expect((await listPluginServices(d, caller))[0]).toMatchObject({ compatible: false, reason: "model-ledger-unavailable" });
    expect((await callPluginService(d, caller, ["c"], "p", "run", {})).ok).toBe(false);
    expect(load).not.toHaveBeenCalled();
  });
});
