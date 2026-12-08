import { describe, expect, it, vi } from "vitest";
import { Enums } from "@cornerstonejs/core";
import type { RenderingEngine } from "@cornerstonejs/core";
import { applyMprSlab, mprBlendModeFor, mprVrAllowed, vrTransition } from "./mpr";

describe("mprVrAllowed / mprBlendModeFor / vrTransition", () => {
  it("VR は CT だけ", () => {
    expect(mprVrAllowed("CT")).toBe(true);
    expect(mprVrAllowed("ct")).toBe(true);
    for (const m of ["MR", "PT", "", null, undefined]) expect(mprVrAllowed(m)).toBe(false);
  });
  it("VR は COMPOSITE、他は従来どおり", () => {
    expect(mprBlendModeFor("VR")).toBe(Enums.BlendModes.COMPOSITE);
    expect(mprBlendModeFor("MIP")).toBe(Enums.BlendModes.MAXIMUM_INTENSITY_BLEND);
    expect(mprBlendModeFor(null)).toBe(Enums.BlendModes.COMPOSITE);
  });
  it("遷移の判定", () => {
    expect(vrTransition(null, "VR")).toBe("enter");
    expect(vrTransition("MIP", "VR")).toBe("enter");
    expect(vrTransition("VR", "MIP")).toBe("leave");
    expect(vrTransition("VR", null)).toBe("leave");
    expect(vrTransition("VR", "VR")).toBe("stay");
    expect(vrTransition("MIP", "AVG")).toBe("none");
  });
});

// 偽の vtk property / viewport（applyPreset が伝達関数を差し替える挙動を再現）
function fakeViewport() {
  const state = { rgb: { id: "gray" } as unknown, opacity: { id: "none" } as unknown, shade: false, grad: false, ambient: 0.2 };
  const prop = {
    getRGBTransferFunction: () => state.rgb,
    setRGBTransferFunction: (_: number, v: unknown) => (state.rgb = v),
    getScalarOpacity: () => state.opacity,
    setScalarOpacity: (_: number, v: unknown) => (state.opacity = v),
    getUseGradientOpacity: () => state.grad,
    setUseGradientOpacity: (_: number, v: boolean) => (state.grad = v),
    getShade: () => state.shade,
    setShade: (v: boolean) => (state.shade = v),
    getAmbient: () => state.ambient,
    setAmbient: (v: number) => (state.ambient = v),
    getDiffuse: () => 0.7,
    setDiffuse: () => undefined,
    getSpecular: () => 0,
    setSpecular: () => undefined,
    getSpecularPower: () => 1,
    setSpecularPower: () => undefined,
  };
  const vp = {
    getDefaultActor: () => ({ actor: { getProperty: () => prop } }),
    setBlendMode: vi.fn(),
    setSlabThickness: vi.fn(),
    resetSlabThickness: vi.fn(),
    setProperties: vi.fn(() => {
      // applyPreset: 伝達関数を新しく作って差し替え、陰影を ON にする
      state.rgb = { id: "preset-color" };
      state.opacity = { id: "preset-opacity" };
      state.grad = true;
      state.shade = true;
      state.ambient = 0.1;
    }),
    render: vi.fn(),
  };
  return { vp, state };
}

describe("applyMprSlab の VR", () => {
  it("VR に入ると全幅の半分とプリセットを渡し、抜けると元の伝達関数・陰影へ戻す", () => {
    const { vp, state } = fakeViewport();
    const engine = { getViewport: () => vp } as unknown as RenderingEngine;
    const id = "t-1";
    applyMprSlab(engine, [id], { projection: null, thicknessMm: 5 });
    applyMprSlab(engine, [id], { projection: "VR", thicknessMm: 10, vrPreset: "CT-Bone" });
    expect(vp.setSlabThickness).toHaveBeenLastCalledWith(5);
    expect(vp.setProperties).toHaveBeenCalledTimes(1);
    expect((state.rgb as { id: string }).id).toBe("preset-color");
    // VR のまま陰影だけ変える → プリセットを掛け直さない
    applyMprSlab(engine, [id], { projection: "VR", thicknessMm: 10, vrPreset: "CT-Bone", shade: false });
    expect(vp.setProperties).toHaveBeenCalledTimes(1);
    expect(state.shade).toBe(false);
    // 抜ける
    applyMprSlab(engine, [id], { projection: "MIP", thicknessMm: 10 });
    expect((state.rgb as { id: string }).id).toBe("gray");
    expect((state.opacity as { id: string }).id).toBe("none");
    expect(state.grad).toBe(false);
    expect(state.shade).toBe(false);
    expect(state.ambient).toBe(0.2);
    expect(vp.setBlendMode).toHaveBeenLastCalledWith(Enums.BlendModes.MAXIMUM_INTENSITY_BLEND);
  });
  it("プリセットを変えると掛け直す", () => {
    const { vp } = fakeViewport();
    const engine = { getViewport: () => vp } as unknown as RenderingEngine;
    applyMprSlab(engine, ["t-2"], { projection: "VR", thicknessMm: 5, vrPreset: "CT-Bone" });
    applyMprSlab(engine, ["t-2"], { projection: "VR", thicknessMm: 5, vrPreset: "CT-Soft-Tissue" });
    expect(vp.setProperties).toHaveBeenCalledTimes(2);
  });
});
