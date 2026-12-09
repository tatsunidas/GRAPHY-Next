/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it, vi } from "vitest";
import type { Preset3d } from "./preset3d";
import { executePreset3dCommand, type Preset3dCommandDeps } from "./preset3dCommands";

const preset = (id: string, name: string): Preset3d => ({ id, name, group: "g", modality: "CT" }) as Preset3d;
const items = [preset("aaaa1111", "chest"), preset("bbbb2222", "dup"), preset("cccc3333", "dup")];
const deps = (over: Partial<Preset3dCommandDeps> = {}) => {
  const select = vi.fn(() => true);
  return { select, d: { ready: true, mode: "VR", modality: "CT", select, load: async () => ({ items, broken: ["x"] }), ...over } };
};
const apply = (d: Preset3dCommandDeps, params: unknown) => executePreset3dCommand(d, { kind: "apply3dPreset", params });

describe("executePreset3dCommand", () => {
  it("一覧", async () => {
    const r = await executePreset3dCommand(deps().d, { kind: "list3dPresets" });
    expect(r.data!.builtin).toContain("CT-Bone");
    expect((r.data!.presets as unknown[]).length).toBe(3);
    expect(r.data!.broken).toBe(1);
  });

  it("自作は id か名前で、組み込みと none は id で当てる", async () => {
    const a = deps();
    expect(await apply(a.d, { id: "aaaa1111" })).toEqual({ ok: true, data: { applied: "aaaa1111", clamped: true } });
    expect(a.select).toHaveBeenLastCalledWith("user:aaaa1111", items[0]);
    expect((await apply(a.d, { name: " chest " })).ok).toBe(true);
    expect((await apply(a.d, { id: "CT-Bone" })).ok).toBe(true);
    expect(a.select).toHaveBeenLastCalledWith("CT-Bone");
    expect((await apply(a.d, { id: "none" })).ok).toBe(true);
  });

  it("失敗では画面を変えない", async () => {
    const a = deps();
    for (const [params, error] of [
      [{}, "bad-param:id"],
      [{ id: "x", name: "y" }, "bad-param:id"],
      [{ id: "zzzz9999" }, "preset-not-found"],
      [{ id: "MR-Angio" }, "preset-not-found"],
      [{ name: "dup" }, "preset-ambiguous"],
    ] as const) {
      expect((await apply(a.d, params)).error).toBe(error);
    }
    expect((await apply({ ...a.d, mode: "MIP" }, { id: "aaaa1111" })).error).toBe("not-vr-mode");
    expect((await apply({ ...a.d, ready: false }, { id: "aaaa1111" })).error).toBe("no-volume");
    expect(a.select).not.toHaveBeenCalled();
  });
});
