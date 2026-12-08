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
  resize: vi.fn(),
  destroy: vi.fn(),
};
const marker = { setCenter: vi.fn(), setVisible: vi.fn(), destroy: vi.fn() };
const imageData = { getSpacing: () => [1, 1, 1], getPointData: () => ({ getScalars: () => ({ getRange: () => [0, 100] }) }) };

vi.mock("../viewer/vtkVolumeView", () => ({
  createVtkVolumeView: vi.fn(() => view),
  vtkImageDataFromVolume: vi.fn(() => imageData),
  isWebGLContextUnavailable: () => false,
}));
vi.mock("../viewer/vtkCrossMarker", () => ({ createCrossMarker: vi.fn(() => marker) }));
vi.mock("../viewer/debugApi", () => ({ publishMpr3dControl: vi.fn() }));
vi.mock("../viewer3d/volumeCut", () => ({ makeCameraProjector: () => null }));
vi.mock("../i18n/i18n", () => {
  const t = (k: string) => k;
  return { useI18n: () => ({ t }) };
});

import { Mpr3dPanel } from "./Mpr3dPanel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const colors = [[1, 0, 0], [0, 1, 0], [0, 0, 1]] as const;

describe("Mpr3dPanel", () => {
  beforeEach(() => vi.clearAllMocks());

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
