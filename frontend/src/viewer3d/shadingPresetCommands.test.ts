import { describe, expect, it, vi } from "vitest";
import { executeShadingCommand } from "./shadingPresetCommands";
import { subscribeShadingApplied } from "../viewer/cinematicPresetStore";
import { CINE_PARAM_FALLBACK, type CinematicPreset } from "../viewer/cinematicPreset";

const mk = (id: string, name: string, over: Partial<CinematicPreset["params"]> = {}): CinematicPreset => ({
  id,
  name,
  params: { ...CINE_PARAM_FALLBACK, enabled: true, ambient: 0.4, ...over },
});
const store = (items: CinematicPreset[], broken = 0, defaultId = "") => ({ load: async () => ({ items, broken: Array(broken).fill({}), defaultId }) });
const fakeView = (range: [number, number] = [-1000, 3000]) => ({ setCinematic: vi.fn(), getScalarRange: () => range });

describe("executeShadingCommand", () => {
  const items = [mk("aaaa1111", "軟部"), mk("bbbb2222", "骨", { gradientOpacity: true, gradientOpacityMin: -5000, gradientOpacityMax: 9000 }), mk("cccc3333", "軟部")];

  it("list: 全項目と broken 件数を返し、適用はしない", async () => {
    const v = fakeView();
    const r = await executeShadingCommand({ view: v, ...store(items, 2) }, { kind: "list3dShading" });
    expect(r.ok).toBe(true);
    const d = r.data as { presets: { id: string; params: unknown; isDefault: boolean }[]; broken: number };
    expect(d.presets.map((x) => x.id)).toEqual(["aaaa1111", "bbbb2222", "cccc3333"]);
    expect(d.broken).toBe(2);
    expect(v.setCinematic).not.toHaveBeenCalled();
  });
  it("list: 既定のプリセットに isDefault が付く", async () => {
    const r = await executeShadingCommand({ view: null, ...store(items, 0, "bbbb2222") }, { kind: "list3dShading" });
    const d = r.data as { presets: { id: string; isDefault: boolean }[] };
    expect(d.presets.filter((x) => x.isDefault).map((x) => x.id)).toEqual(["bbbb2222"]);
  });
  it("list: 3D が無くても読める", async () => {
    expect((await executeShadingCommand({ view: null, ...store(items) }, { kind: "list3dShading" })).ok).toBe(true);
  });
  it("apply: id で適用し、保存値そのまま・通知が飛ぶ", async () => {
    const v = fakeView();
    const got = vi.fn();
    const off = subscribeShadingApplied(got);
    const r = await executeShadingCommand({ view: v, ...store(items) }, { kind: "apply3dShading", params: { id: "aaaa1111" } });
    off();
    expect(r).toEqual({ ok: true, data: { applied: "aaaa1111", clamped: false } });
    expect(v.setCinematic).toHaveBeenCalledWith(items[0].params);
    expect(got).toHaveBeenCalledOnce();
  });
  it("apply: 値域外の勾配不透明度は丸め、clamped:true", async () => {
    const v = fakeView();
    const r = await executeShadingCommand({ view: v, ...store(items) }, { kind: "apply3dShading", params: { id: "bbbb2222" } });
    expect(r.data).toEqual({ applied: "bbbb2222", clamped: true });
    const sent = v.setCinematic.mock.calls[0][0];
    expect(sent.gradientOpacityMin).toBeGreaterThanOrEqual(-1000);
    expect(sent.gradientOpacityMax).toBeLessThanOrEqual(3000);
  });
  it("apply: 名前で適用。重複名は preset-ambiguous、未知は preset-not-found（適用しない）", async () => {
    const v = fakeView();
    expect((await executeShadingCommand({ view: v, ...store(items) }, { kind: "apply3dShading", params: { name: "骨" } })).data?.applied).toBe("bbbb2222");
    v.setCinematic.mockClear();
    expect((await executeShadingCommand({ view: v, ...store(items) }, { kind: "apply3dShading", params: { name: "軟部" } })).error).toBe("preset-ambiguous");
    expect((await executeShadingCommand({ view: v, ...store(items) }, { kind: "apply3dShading", params: { id: "zzzz9999" } })).error).toBe("preset-not-found");
    expect(v.setCinematic).not.toHaveBeenCalled();
  });
  it("apply: 3D が無い・引数が不正・未知の kind", async () => {
    expect((await executeShadingCommand({ view: null, ...store(items) }, { kind: "apply3dShading", params: { id: "aaaa1111" } })).error).toBe("no-volume");
    const v = fakeView();
    expect((await executeShadingCommand({ view: v, ...store(items) }, { kind: "apply3dShading", params: {} })).error).toBe("bad-param:id");
    expect((await executeShadingCommand({ view: v, ...store(items) }, { kind: "apply3dShading", params: { id: "aaaa1111", name: "骨" } })).error).toBe("bad-param:id");
    expect((await executeShadingCommand({ view: v, ...store(items) }, { kind: "zzz" })).error).toBe("bad-command");
  });
});
