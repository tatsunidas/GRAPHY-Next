// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n/i18n";
import { clearUndo, redo, undo } from "./undoStore";
import { VolumeCutController } from "./volumeCutController";
import { Viewer3DCutOverlay } from "./Viewer3DCutOverlay";
import { Viewer3DVolumeCutPanel } from "./Viewer3DVolumeCutPanel";
import type { VtkVolumeView } from "../viewer/vtkVolumeView";

vi.mock("../viewer/vtkVolumeView", () => ({ vtkImageDataFromVolume: () => null }));
vi.mock("./scene3d", () => ({ cutRoiLasso: () => null }));
vi.mock("./scene3dStore", () => ({ useSceneObjects: () => [] }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// 正射影: x[-4,4]・y[-4,4] を画面全体に写すカメラ。
const camera = {
  getViewMatrix: () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
  getProjectionMatrix: () => [0.25, 0, 0, 0, 0, 0.25, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
};
const view = {
  getSceneParts: () => ({
    renderer: { getActiveCamera: () => camera },
    render: () => undefined,
    imageData: { getDimensions: () => [4, 4, 2], getSpacing: () => [1, 1, 1], getOrigin: () => [-1.5, -1.5, 0], getDirection: () => [1, 0, 0, 0, 1, 0, 0, 0, 1] },
  }),
} as unknown as VtkVolumeView;

let root: Root;
let host: HTMLDivElement;
const el = <T extends Element = HTMLElement>(id: string) => host.querySelector<T>(`[data-testid="${id}"]`);

beforeEach(() => {
  clearUndo();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, width: 400, height: 400 } as DOMRect);
  (SVGElement.prototype as unknown as { setPointerCapture: () => void }).setPointerCapture = () => undefined;
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

const pointer = (target: Element, type: string, x: number, y: number) =>
  act(async () => {
    target.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0 }));
  });

describe("ボリュームの切り取り", () => {
  it("既定のまま左半分を囲む → 件数が出る → 元に戻す → すべて戻す", async () => {
    let data = Float32Array.from({ length: 32 }, (_, i) => i);
    const original = data.slice();
    const ctl = new VolumeCutController({
      geom: { dims: [4, 4, 2], spacing: [1, 1, 1], origin: [-1.5, -1.5, 0], direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] }, voxelMm3: 1000,
      getData: () => data as never, setData: (d) => (data = d as never),
      original: (i) => original[i], sourceArray: () => null, scale: () => 1, commit: () => undefined,
    });
    await act(async () => {
      root.render(
        <I18nProvider>
          <Viewer3DVolumeCutPanel controller={ctl} usable active onToggle={() => undefined} />
          <Viewer3DCutOverlay view={view} volume={ctl} onDone={() => undefined} />
        </I18nProvider>,
      );
    });
    expect(el<HTMLButtonElement>("viewer3d-vcut-reset")!.disabled).toBe(true);
    const svg = host.querySelector("svg")!;
    await pointer(svg, "pointerdown", 0, 0);
    for (const [x, y] of [[200, 0], [200, 400], [0, 400]]) await pointer(svg, "pointermove", x, y);
    await pointer(svg, "pointerup", 0, 400);
    await act(() => new Promise((r) => setTimeout(r, 30)));
    expect(el("viewer3d-vcut-count")!.dataset).toMatchObject({ cuts: "1", voxels: "16" });
    expect(Array.from(data)).toEqual(Array.from(original, (v, i) => (i % 4 < 2 ? 0 : v)));
    expect(el("viewer3d-cut-status")!.textContent).toContain("16");
    await act(async () => undo());
    expect(el("viewer3d-vcut-count")).toBeNull();
    expect(data).toEqual(original);
    await act(async () => redo());

    // 書き出し → すべて戻す → 同じファイルを読み込むと、同じ状態になる
    const blobs: Blob[] = [];
    URL.createObjectURL = (b: Blob) => (blobs.push(b), "blob:x");
    URL.revokeObjectURL = () => undefined;
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    await act(async () => el<HTMLButtonElement>("viewer3d-vcut-export")!.click());
    const cut = data.slice();
    const saved = await new Promise<string>((r) => {
      const reader = new FileReader();
      reader.onload = () => r(reader.result as string);
      reader.readAsText(blobs[0]);
    });
    await act(async () => el<HTMLButtonElement>("viewer3d-vcut-reset")!.click());
    expect(el("viewer3d-vcut-count")).toBeNull();
    expect(data).toEqual(original);
    expect(el<HTMLButtonElement>("viewer3d-vcut-export")!.disabled).toBe(true);

    const load = async (text: string) => {
      const input = el<HTMLInputElement>("viewer3d-vcut-import-input")!;
      const file = new File([text], "3d-cut.json");
      file.text = async () => text;
      Object.defineProperty(input, "files", { configurable: true, value: [file] });
      await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
      await act(() => new Promise((r) => setTimeout(r, 30)));
    };
    await load("{}");
    expect(el("viewer3d-vcut-message")!.textContent).not.toBe("");
    expect(data).toEqual(original);
    await load(saved);
    expect(el("viewer3d-vcut-align")).toBeNull();
    expect(data).toEqual(cut);

    // 形の違うボリュームの切り方は、位置合わせを聞いてから当てる
    await act(async () => undo());
    const parsed = JSON.parse(saved);
    parsed.geom.origin = [100, 0, 0];
    await load(JSON.stringify(parsed));
    expect(el("viewer3d-vcut-align")).not.toBeNull();
    expect(data).toEqual(original);
    await act(async () => el<HTMLInputElement>("viewer3d-vcut-align-patient")!.click());
    await act(async () => el<HTMLButtonElement>("viewer3d-vcut-align-apply")!.click());
    await act(() => new Promise((r) => setTimeout(r, 30)));
    expect(data).toEqual(cut);
  });
});
