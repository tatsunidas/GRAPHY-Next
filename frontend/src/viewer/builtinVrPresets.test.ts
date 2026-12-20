import { CONSTANTS } from "@cornerstonejs/core";
import { describe, expect, it } from "vitest";
import { BUILTIN_VR_PRESET_NAMES, registerBuiltinVrPresets } from "./builtinVrPresets";
import { presetsForModality } from "./transferFunction";
import { parseViewportPreset } from "./vrPreset";

const list = (CONSTANTS as unknown as { VIEWPORT_PRESETS: { name: string }[] }).VIEWPORT_PRESETS;

describe("本体が足す既定の VR プリセット", () => {
  it("2 回登録しても件数は増えない", () => {
    const n = list.length;
    registerBuiltinVrPresets();
    registerBuiltinVrPresets();
    expect(list.length).toBe(n);
    for (const name of BUILTIN_VR_PRESET_NAMES) expect(list.filter((p) => p.name === name).length).toBe(1);
  });

  it("CT の一覧に出て、MR の一覧には出ない", () => {
    expect(BUILTIN_VR_PRESET_NAMES).toEqual(["CT-Head-Neck-Translucent", "CT-Head-Neck-Muscle"]);
    for (const name of BUILTIN_VR_PRESET_NAMES) {
      expect(presetsForModality("CT")).toContain(name);
      expect(presetsForModality("MR")).not.toContain(name);
    }
  });

  it("CT-Head-Neck-Muscle: 歯の値（1900 HU）は白、筋の値（95 HU）の不透明度は 0.40", () => {
    const p = parseViewportPreset("CT-Head-Neck-Muscle")!;
    expect(p.color.length).toBe(11);
    expect(p.color.find((c) => c.x === 1900)).toEqual({ x: 1900, r: 1, g: 1, b: 1 });
    expect(p.color.find((c) => c.x === 62)).toEqual({ x: 62, r: 0.470588, g: 0.023529, b: 0.023529 });
    expect(p.opacity).toEqual([
      { x: -3024, o: 0 }, { x: -40, o: 0 }, { x: 45, o: 0.01 }, { x: 95, o: 0.4 }, { x: 120, o: 0.4 },
      { x: 170, o: 0.12 }, { x: 260, o: 0.45 }, { x: 440, o: 0.7 }, { x: 3071, o: 0.75 },
    ]);
    expect(p.shade).toBe(true);
  });

  it("CT-Head-Neck-Translucent: 点の数と両端", () => {
    const p = parseViewportPreset("CT-Head-Neck-Translucent")!;
    expect(p.color.length).toBe(8);
    expect(p.opacity[0]).toEqual({ x: -3024, o: 0 });
    expect(p.opacity[p.opacity.length - 1]).toEqual({ x: 3071, o: 0.75 });
  });
});
