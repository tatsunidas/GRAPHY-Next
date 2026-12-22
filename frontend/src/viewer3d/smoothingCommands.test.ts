import { describe, expect, it, vi } from "vitest";
import { executeSmoothingCommand, type SmoothingView } from "./smoothingCommands";
import type { VtkSmoothingState } from "../viewer/vtkVolumeView";

function view(state: Partial<VtkSmoothingState> = {}) {
  let st: VtkSmoothingState = { sigmaMm: 0, computing: false, progress: 0, ...state };
  const setSmoothing = vi.fn((s: number) => {
    st = { ...st, sigmaMm: s, computing: s > 0 };
    return true;
  });
  const v: SmoothingView = { setSmoothing, getSmoothing: () => st };
  return { v, setSmoothing };
}
const cmd = (params: unknown) => ({ kind: "set3dSmoothing", params });

describe("executeSmoothingCommand", () => {
  it("σ を渡すと適用し、sigmaMm と computing だけを返す", async () => {
    const t = view();
    expect(await executeSmoothingCommand({ view: t.v }, cmd({ sigmaMm: 1.5 }))).toEqual({ ok: true, data: { sigmaMm: 1.5, computing: true } });
    expect(t.setSmoothing).toHaveBeenCalledWith(1.5);
    expect(await executeSmoothingCommand({ view: t.v }, cmd({ sigmaMm: 0 }))).toEqual({ ok: true, data: { sigmaMm: 0, computing: false } });
  });
  it("不正な σ は適用せず bad-param:sigmaMm", async () => {
    const t = view();
    for (const bad of [{}, { sigmaMm: -1 }, { sigmaMm: 3.5 }, { sigmaMm: "1" }, { sigmaMm: NaN }, undefined]) {
      expect(await executeSmoothingCommand({ view: t.v }, cmd(bad))).toEqual({ ok: false, error: "bad-param:sigmaMm" });
    }
    expect(t.setSmoothing).not.toHaveBeenCalled();
  });
  it("3D が無ければ no-volume、メモリ不足なら smoothing-unavailable、知らない kind は bad-command", async () => {
    expect(await executeSmoothingCommand({ view: null }, cmd({ sigmaMm: 1 }))).toEqual({ ok: false, error: "no-volume" });
    const t = view({ unavailable: { reason: "memory", neededMb: 9999 } });
    expect(await executeSmoothingCommand({ view: t.v }, cmd({ sigmaMm: 1 }))).toEqual({ ok: false, error: "smoothing-unavailable" });
    expect(await executeSmoothingCommand({ view: t.v }, { kind: "x" })).toEqual({ ok: false, error: "bad-command" });
  });
});
