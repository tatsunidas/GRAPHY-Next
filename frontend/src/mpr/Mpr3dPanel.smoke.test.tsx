// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const view = {
  setRotateMode: vi.fn(),
  setParallelProjection: vi.fn(),
  snapOrientation: vi.fn(),
  setWindowLevel: vi.fn(),
  getSceneParts: vi.fn(() => ({})),
  getState: vi.fn(),
  pickMipPointAt: vi.fn((): number[] | null => null),
  setColorLut: vi.fn(),
  applyCamera: vi.fn(),
  resize: vi.fn(),
  destroy: vi.fn(),
};
const marker = { setCenter: vi.fn(), setVisible: vi.fn(), destroy: vi.fn() };
const imageData = { getBounds: () => [0, 10, 0, 20, 0, 30], getSpacing: () => [1, 1, 1], getPointData: () => ({ getScalars: () => ({ getRange: () => [0, 100] }) }) };

vi.mock("../viewer/vtkVolumeView", () => ({
  createVtkVolumeView: vi.fn(() => view),
  vtkImageDataFromVolume: vi.fn(() => imageData),
  isWebGLContextUnavailable: () => false,
}));
const mip = vi.fn();
vi.mock("./useForegroundMip", () => ({ useForegroundMip: (content: unknown) => mip(content) }));
vi.mock("../viewer/vtkCrossMarker", () => ({ createCrossMarker: vi.fn(() => marker) }));
vi.mock("../viewer/debugApi", () => ({ publishMpr3dControl: vi.fn() }));
vi.mock("../viewer3d/volumeCut", () => ({ makeCameraProjector: () => null }));
vi.mock("../i18n/i18n", () => {
  const t = (k: string) => k;
  return { useI18n: () => ({ t }) };
});

import { Mpr3dPanel } from "./Mpr3dPanel";
import type { FusionSections } from "./useMprFusion";
import { createVtkVolumeView } from "../viewer/vtkVolumeView";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const colors = [[1, 0, 0], [0, 1, 0], [0, 0, 1]] as const;

describe("Mpr3dPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mip.mockReturnValue({ volume: null, problem: null });
  });

  it("重ねたシリーズがあれば、投影する対象を切り替えて戻せる。無ければ切り替えを出さない", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    const q = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    const content = { window: { center: 5, width: 10 }, lut: { r: [0], g: [0], b: [0] }, tone: null };
    const fusion = { shared: { label: "PET WB" }, loaded: content, unit: "SUVbw", geometryKey: "k", unconfirmed: true, problem: null } as unknown as FusionSections;
    const render = (f?: FusionSections) =>
      act(() => root.render(<Mpr3dPanel volumeId="v" scheme="biped" point={null} voi={null} colors={colors} onPick={vi.fn()} fusion={f} />));
    const source = () => q("mpr-3d-source-label")!.dataset.source;

    render();
    expect(q("mpr-3d-source-fg")).toBeNull();
    render(fusion);
    expect(source()).toBe("background");

    // 作っている間は下の画像のまま
    act(() => q("mpr-3d-source-fg")!.click());
    expect(source()).toBe("background");
    expect(q("mpr-3d-source-status")!.textContent).toBe("mpr.view3d.fgBuilding");
    expect(view.setColorLut).not.toHaveBeenCalled();

    const fgImage = { ...imageData };
    mip.mockReturnValue({ volume: { imageData: fgImage, dims: [2, 3, 4], max: 9 }, problem: null });
    view.getState.mockReturnValue({ position: [0, -10, 0], focalPoint: [0, 0, 0], viewUp: [0, 0, 1] });
    render({ ...fusion });
    expect(source()).toBe("foreground");
    expect(q("mpr-3d-source-label")!.textContent).toContain("mpr.view3d.fgTitle");
    expect(q("mpr-3d-source-unconfirmed")).not.toBeNull();
    expect(createVtkVolumeView).toHaveBeenLastCalledWith(expect.anything(), fgImage, expect.objectContaining({ mode: "MIP", center: 5, width: 10 }));
    expect(view.setColorLut).toHaveBeenLastCalledWith(content.lut);
    // 向きは引き継ぐ
    expect(view.applyCamera).toHaveBeenLastCalledWith({ direction: [0, 10, 0], up: [0, 0, 1], focalPoint: [5, 10, 15] });

    act(() => q("mpr-3d-source-bg")!.click());
    expect(source()).toBe("background");
    expect(createVtkVolumeView).toHaveBeenLastCalledWith(expect.anything(), imageData, expect.objectContaining({ mode: "MIP" }));

    // 2D で外したら下の画像に戻り、切り替えも消える
    act(() => q("mpr-3d-source-fg")!.click());
    render({ ...fusion, shared: null, loaded: null });
    expect(source()).toBe("background");
    expect(q("mpr-3d-source-fg")).toBeNull();
    act(() => root.unmount());
  });

  it("大きすぎるときは理由を出し、下の画像のまま", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    mip.mockReturnValue({ volume: null, problem: "too-large" });
    const fusion = { shared: { label: "PET" }, loaded: {}, unit: "", geometryKey: "k", unconfirmed: false, problem: null } as unknown as FusionSections;
    act(() => root.render(<Mpr3dPanel volumeId="v" scheme="biped" point={null} voi={null} colors={colors} onPick={vi.fn()} fusion={fusion} />));
    act(() => (host.querySelector('[data-testid="mpr-3d-source-fg"]') as HTMLButtonElement).click());
    expect(host.querySelector('[data-testid="mpr-3d-source-status"]')!.textContent).toBe("mpr.view3d.fgProblem.too-large");
    act(() => root.unmount());
  });

  it("開く → 交点と窓の更新 → 向きボタン → 閉じる", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    const onPick = vi.fn();
    const render = (point: [number, number, number], voi: { lower: number; upper: number }) =>
      act(() => root.render(<Mpr3dPanel volumeId="v" scheme="biped" point={point} voi={voi} colors={colors} onPick={onPick} />));

    render([1, 2, 3], { lower: 0, upper: 100 });
    expect(view.snapOrientation).toHaveBeenLastCalledWith("COR");
    expect(marker.setCenter).toHaveBeenLastCalledWith([1, 2, 3]);

    render([4, 5, 6], { lower: 20, upper: 60 });
    expect(marker.setCenter).toHaveBeenLastCalledWith([4, 5, 6]);
    expect(view.setWindowLevel).toHaveBeenLastCalledWith(40, 40);

    act(() => (host.querySelector('[data-testid="mpr-3d-snap-sag"]') as HTMLButtonElement).click());
    expect(view.snapOrientation).toHaveBeenLastCalledWith("SAG");
    expect(view.destroy).not.toHaveBeenCalled();

    const dblclick = () => act(() => void host.querySelector('[data-testid="mpr-3d-view"]')!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
    dblclick();
    expect(onPick).not.toHaveBeenCalled();
    view.pickMipPointAt.mockReturnValueOnce([7, 8, 9]);
    dblclick();
    expect(onPick).toHaveBeenLastCalledWith([7, 8, 9]);

    act(() => root.unmount());
    expect(marker.destroy).toHaveBeenCalledTimes(1);
    expect(view.destroy).toHaveBeenCalledTimes(1);
  });
});
