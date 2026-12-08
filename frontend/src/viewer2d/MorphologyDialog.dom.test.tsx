// @vitest-environment jsdom
/*
 * 整形ダイアログの DOM 煙テスト: 既定のまま実行 → 穴埋めは半径なし → 上書きは確認が要る → 3D が使えない理由。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n/i18n";

const loadMorphSource = vi.fn();
const runMorph = vi.fn();
vi.mock("../viewer/roiMorphology", () => ({
  loadMorphSource: (...a: unknown[]) => loadMorphSource(...a),
  runMorph: (...a: unknown[]) => runMorph(...a),
}));

import { MorphologyDialog } from "./MorphologyDialog";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const onDone = vi.fn();

beforeEach(() => {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  loadMorphSource.mockReset().mockResolvedValue({ unit: "mm", problem3d: null });
  runMorph.mockReset().mockResolvedValue({ status: "ok", segId: "new-1", before: { voxels: 10, volumeMl: 1 }, after: { voxels: 20, volumeMl: 2 } });
  onDone.mockReset();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const el = <T extends HTMLElement = HTMLElement>(id: string) => host.querySelector<T>(`[data-testid="${id}"]`);
const wait = () => act(async () => { await new Promise((r) => setTimeout(r, 60)); });
const click = async (id: string) => { act(() => el(id)!.click()); await wait(); };

const ONE = [{ kind: "painted" as const, maskId: "m1", writeIndex: 1 }];
async function open(operands: Parameters<typeof MorphologyDialog>[0]["operands"] = ONE, locked = false) {
  act(() => {
    root.render(createElement(I18nProvider, null, createElement(MorphologyDialog, {
      operands, locked, name: "liver", viewportIds: ["v1"], onDone, onClose: vi.fn(),
    })));
  });
  await wait();
}

describe("MorphologyDialog", () => {
  it("runs with the defaults: dilate 3 mm, 3D, new ROI", async () => {
    await open();
    await click("morph-run");
    expect(runMorph).toHaveBeenCalledTimes(1);
    expect(runMorph.mock.calls[0][1]).toMatchObject({ op: "dilate", dim: "3d", radius: 3, output: "new" });
    expect(runMorph.mock.calls[0][1].name).toMatch(/^liver \(.+ 3 mm\)$/);
    expect(el("morph-result")!.textContent).toContain("1.00 mL → 2.00 mL");
    expect(onDone).toHaveBeenCalledWith("new-1");
  });

  it("overwrite does nothing until it is confirmed", async () => {
    await open();
    await click("morph-out-overwrite");
    await click("morph-run");
    expect(runMorph).not.toHaveBeenCalled();
    await click("morph-confirm");
    expect(runMorph.mock.calls[0][1]).toMatchObject({ output: "overwrite" });
  });

  it("fill holes has no radius", async () => {
    await open();
    const select = el<HTMLSelectElement>("morph-op")!;
    act(() => { select.value = "fill"; select.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(el("morph-radius")).toBeNull();
  });

  it("falls back to 2D and says why 3D is not available", async () => {
    loadMorphSource.mockResolvedValue({ unit: "px", problem3d: "uncalibrated" });
    await open();
    expect(el<HTMLInputElement>("morph-dim-3d")!.disabled).toBe(true);
    expect(el("morph-3d-reason")).not.toBeNull();
    await click("morph-run");
    expect(runMorph.mock.calls[0][1]).toMatchObject({ dim: "2d" });
  });

  it("reports an empty result without selecting anything", async () => {
    runMorph.mockResolvedValue({ status: "empty" });
    await open();
    await click("morph-run");
    expect(el("morph-result")!.textContent).toBeTruthy();
    expect(onDone).not.toHaveBeenCalled();
  });
});

describe("MorphologyDialog: 凸包", () => {
  const choose = (value: string) => {
    const select = el<HTMLSelectElement>("morph-op")!;
    act(() => { select.value = value; select.dispatchEvent(new Event("change", { bubbles: true })); });
  };

  it("has no radius, and remembers the per-object checkbox", async () => {
    localStorage.removeItem("graphy.morph.hullPerObject");
    await open();
    expect(el("morph-hull-per-object")).toBeNull();
    choose("hull");
    expect(el("morph-radius")).toBeNull();
    expect(el<HTMLInputElement>("morph-hull-per-object")!.checked).toBe(false);
    await click("morph-run");
    expect(runMorph.mock.calls[0][1]).toMatchObject({ op: "hull", dim: "3d", perObject: false });
    await click("morph-hull-per-object");
    act(() => root.unmount());
    root = createRoot(host);
    await open();
    choose("hull");
    expect(el<HTMLInputElement>("morph-hull-per-object")!.checked).toBe(true);
    await click("morph-run");
    expect(runMorph.mock.calls[1][1]).toMatchObject({ perObject: true });
    localStorage.removeItem("graphy.morph.hullPerObject");
  });
});

describe("MorphologyDialog: 複数の対象", () => {
  const MANY = [...ONE, { kind: "shape" as const, uid: "a1" }, { kind: "shape" as const, uid: "a2" }];

  it("shows the breakdown, and replace needs a confirmation", async () => {
    await open(MANY);
    expect(el("morph-inputs")!.textContent).toMatch(/1.+2/);
    expect(el("morph-out-overwrite")).toBeNull();
    await click("morph-out-replace");
    await click("morph-run");
    expect(runMorph).not.toHaveBeenCalled();
    await click("morph-confirm");
    expect(runMorph.mock.calls[0][1]).toMatchObject({ output: "replace" });
    expect(runMorph.mock.calls[0][1].name).toMatch(/^liver .*2.* \(/);
    expect(el<HTMLButtonElement>("morph-run")!.disabled).toBe(true);
  });

  it("a locked shape disables replace; a single shape offers replace, not overwrite", async () => {
    await open([{ kind: "shape", uid: "a1" }], true);
    expect(el<HTMLInputElement>("morph-out-replace")!.disabled).toBe(true);
    expect(el("morph-locked")).not.toBeNull();
    expect(el("morph-out-overwrite")).toBeNull();
  });

  it("says why it cannot run for another series", async () => {
    loadMorphSource.mockResolvedValue("series");
    await open(MANY);
    expect(el<HTMLButtonElement>("morph-run")!.disabled).toBe(true);
    expect(el("morph-result")!.textContent).toBeTruthy();
  });
});
