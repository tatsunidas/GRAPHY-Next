/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it, vi } from "vitest";
import { EffectViolation } from "./hostEffects";
import { callPluginService, listPluginServices, satisfiesRange, type CallAuditEntry, type PluginCallDeps } from "./pluginCallCore";
import type { PluginManifest, PluginServiceSpec } from "./pluginTypes";

const SPEC: PluginServiceSpec = {
  name: "segment_organs",
  capability: "segmentation.organs",
  contract: "1.2",
  description: "d",
  effect: "write",
  parameters: { type: "object", properties: { organs: { type: "string", maxLength: 40 } }, required: ["organs"] },
};
const caller = (over: Partial<PluginManifest> = {}): PluginManifest => ({
  id: "orch", name: "Orch", version: "0.1.0", permissions: ["plugin-call"], requires: { "segmentation.organs": ">=1.0 <2.0" }, ...over,
});
const provider = (over: Partial<PluginManifest> = {}): PluginManifest => ({
  id: "prov", name: "Prov", version: "0.3.0", services: [SPEC], callableBy: ["orch"], ...over,
});

function deps(manifests: PluginManifest[], over: Partial<PluginCallDeps> = {}) {
  const audits: CallAuditEntry[] = [];
  const load = vi.fn(async (..._a: Parameters<PluginCallDeps["load"]>) => async (a: Record<string, unknown>) => ({ labels: [0, 1, 2], got: a.organs }));
  const confirm = vi.fn(async (..._a: Parameters<PluginCallDeps["confirm"]>) => true);
  const d: PluginCallDeps = {
    manifests: async () => manifests,
    load,
    confirm,
    audit: (e) => audits.push(e),
    message: (code, vars) => `${code}|${JSON.stringify(vars ?? {})}`,
    ...over,
  };
  return { d, load, confirm, audits };
}
const call = (d: PluginCallDeps, c = caller(), chain = [c.id], args: Record<string, unknown> | undefined = { organs: "lung" }, target = "prov", svc = "segment_organs") =>
  callPluginService(d, c, chain, target, svc, args);

describe("satisfiesRange", () => {
  it("compares MAJOR.MINOR and semver ranges", () => {
    expect(satisfiesRange("1.2", ">=1.0 <2.0")).toBe(true);
    expect(satisfiesRange("2.0", ">=1.0 <2.0")).toBe(false);
    expect(satisfiesRange("0.9", ">=1.0 <2.0")).toBe(false);
    expect(satisfiesRange("0.3.0", ">=0.3.0 <1.0.0")).toBe(true);
    expect(satisfiesRange("1.0", "1.0")).toBe(true);
    expect(satisfiesRange("1.0", "junk")).toBe(false);
    expect(satisfiesRange("x", ">=1.0")).toBe(false);
    expect(satisfiesRange("1.0", "")).toBe(false);
  });
});

// 負例を先に。どれも、相手のコードを読み込まず・確認も出さずに止まること
describe("callPluginService: refusals never load the target nor ask the user", () => {
  interface Refusal {
    name: string;
    expected: string;
    manifests: PluginManifest[];
    caller?: PluginManifest;
    chain?: string[];
    args?: Record<string, unknown>;
    target?: string;
    service?: string;
  }
  const table: Refusal[] = [
    { name: "no plugin-call permission", expected: "permission-denied", manifests: [provider()], caller: caller({ permissions: [] }) },
    { name: "caller not in callableBy", expected: "not-callable", manifests: [provider({ callableBy: ["someone-else"] })] },
    { name: "target not installed", expected: "not-callable", manifests: [] },
    { name: "unknown service", expected: "unknown-service", manifests: [provider()], service: "nope" },
    { name: "self call", expected: "cycle", manifests: [provider()], target: "orch" },
    { name: "target already in chain", expected: "cycle", manifests: [provider()], chain: ["prov", "orch"] },
    { name: "third level", expected: "depth-exceeded", manifests: [provider()], chain: ["lung", "orch", "x"] },
    { name: "caller declares no requires for the capability", expected: "contract-not-declared", manifests: [provider()], caller: caller({ requires: undefined }) },
    { name: "contract major changed", expected: "contract-mismatch", manifests: [provider({ services: [{ ...SPEC, contract: "2.0" }] })] },
    { name: "contract too old", expected: "contract-mismatch", manifests: [provider({ services: [{ ...SPEC, contract: "0.9" }] })] },
    { name: "provider version outside engines.plugins", expected: "contract-mismatch", manifests: [provider({ version: "1.0.0" })], caller: caller({ enginesPlugins: { prov: ">=0.3.0 <1.0.0" } }) },
    { name: "missing required arg", expected: "bad-args", manifests: [provider()], args: {} },
    { name: "unknown arg", expected: "bad-args", manifests: [provider()], args: { organs: "lung", extra: 1 } },
    { name: "arg too long", expected: "bad-args", manifests: [provider()], args: { organs: "x".repeat(41) } },
  ];
  for (const c of table) {
    it(c.name, async () => {
      const { d, load, confirm } = deps(c.manifests);
      const cl = c.caller ?? caller();
      const r = await call(d, cl, c.chain ?? [cl.id], c.args ?? { organs: "lung" }, c.target ?? "prov", c.service ?? "segment_organs");
      expect(r.ok).toBe(false);
      expect(!r.ok && r.error.split(":")[0]).toBe(c.expected);
      expect(load).not.toHaveBeenCalled();
      expect(confirm).not.toHaveBeenCalled();
    });
  }

  it("the user cancelling stops the call before the target is loaded", async () => {
    const { d, load, audits } = deps([provider()], { confirm: vi.fn(async () => false) });
    const r = await call(d);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toBe("cancelled");
    expect(load).not.toHaveBeenCalled();
    expect(audits).toHaveLength(0);
  });

  it("a throwing confirm counts as cancelled", async () => {
    const { d, load } = deps([provider()], { confirm: vi.fn(async () => { throw new Error("x"); }) });
    const r = await call(d);
    expect(!r.ok && r.error).toBe("cancelled");
    expect(load).not.toHaveBeenCalled();
  });
});

describe("callPluginService: running", () => {
  it("passes through the result with provenance and audits one line", async () => {
    const { d, confirm, audits } = deps([provider()]);
    const r = await call(d);
    expect(r).toEqual({ ok: true, data: { labels: [0, 1, 2], got: "lung" }, provider: { pluginId: "prov", pluginVersion: "0.3.0", service: "segment_organs", capability: "segmentation.organs", contract: "1.2" } });
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0][0]).toMatchObject({ callerId: "orch", targetId: "prov", service: "segment_organs", args: { organs: "lung" } });
    expect(audits).toEqual([{ callerId: "orch", targetId: "prov", service: "segment_organs", capability: "segmentation.organs", contract: "1.2", ok: true }]);
  });

  it("hands the target the extended chain", async () => {
    const { d, load } = deps([provider()]);
    await call(d, caller(), ["lung", "orch"]);
    expect(load.mock.calls[0][2]).toEqual(["lung", "orch", "prov"]);
  });

  it("an effect violation, a thrown error and a timeout are reported without the plugin's message", async () => {
    const mk = (fn: () => unknown, extra: Partial<PluginServiceSpec> = {}) =>
      deps([provider({ services: [{ ...SPEC, ...extra }] })], { load: async () => async () => fn() });
    const v = mk(() => { throw new EffectViolation("saveStore", "read"); });
    expect((await call(v.d) as { error: string }).error).toBe("effect-violation");
    const e = mk(() => { throw new Error("secret detail"); });
    const re = await call(e.d);
    expect(!re.ok && re.error).toBe("plugin-error");
    expect(JSON.stringify(re)).not.toContain("secret detail");
    expect(e.audits[0]).toMatchObject({ ok: false, error: "plugin-error" });
    const t = mk(() => new Promise(() => {}), { timeoutSec: 5 });
    vi.useFakeTimers();
    const p = call(t.d);
    await vi.advanceTimersByTimeAsync(5001);
    const rt = await p;
    vi.useRealTimers();
    expect(!rt.ok && rt.error).toBe("timeout");
  });

  it("refuses results that are not JSON or too large instead of correcting them", async () => {
    const circ: Record<string, unknown> = {};
    circ.self = circ;
    const bad = deps([provider()], { load: async () => async () => circ });
    expect((await call(bad.d) as { error: string }).error).toBe("bad-result");
    const big = deps([provider()], { load: async () => async () => ({ s: "x".repeat(1024 * 1024 + 1) }) });
    expect((await call(big.d) as { error: string }).error).toBe("bad-result");
    expect(big.audits[0]).toMatchObject({ ok: false, error: "bad-result" });
  });

  it("an unavailable implementation is reported, not replaced by another provider", async () => {
    const other = provider({ id: "prov2", name: "Prov2" });
    const { d } = deps([provider(), other], { load: async (t) => (t.id === "prov" ? null : async () => ({ ok: 1 })) });
    const r = await call(d);
    expect(!r.ok && r.error).toBe("unavailable");
  });
});

describe("listPluginServices", () => {
  it("lists only callable providers for capabilities the caller requires, with compatibility", async () => {
    const ms = [
      provider(),
      provider({ id: "old", name: "Old", services: [{ ...SPEC, contract: "2.0" }] }),
      provider({ id: "hidden", callableBy: ["someone"] }),
      provider({ id: "other-cap", services: [{ ...SPEC, capability: "x.y" }] }),
    ];
    const { d } = deps(ms);
    const l = await listPluginServices(d, caller());
    expect(l.map((x) => [x.pluginId, x.compatible])).toEqual([["prov", true], ["old", false]]);
    expect(l[1].reason).toContain("2.0");
    expect(await listPluginServices(d, caller(), { capability: "nothing.here" })).toEqual([]);
    expect(await listPluginServices(d, caller({ permissions: [] }))).toEqual([]);
  });
});
