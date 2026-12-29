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
  writeResult: (...a: unknown[]) => writeResult(...a),
  amountOf: (_: unknown, fg: Uint8Array) => ({ voxels: fg.reduce((n, v) => n + v, 0), volumeMl: fg.reduce((n, v) => n + v, 0) / 1000 }),
}));
const writeResult = vi.fn();
const runShapeFilter = vi.fn();
vi.mock("../viewer/shapeFilterClient", () => ({ runShapeFilter: (...a: unknown[]) => runShapeFilter(...a) }));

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

describe("整形の窓: 島", () => {
  it("しきい値は空欄で始まり、入れると消える数が出て、実行で残る島だけを書く。数え直しは 1 回", async () => {
    // 1 行に長さ 3 と 5 の島。画素 1×1 mm・幅 1 mm。
    const fg = Uint8Array.from([1, 1, 1, 0, 1, 1, 1, 1, 1]);
    loadMorphSource.mockResolvedValue({
      unit: "mm", problem3d: "single", stack: ["a"],
      input: { fg, cols: 9, rows: 1, depth: 1, colSpacing: 1, rowSpacing: 1 },
      context: { colSp: 1, rowSp: 1, spacingKnown: true, geometry: { order: [0], positions: [0], widths: [1], kind: "single" } },
    });
    runShapeFilter.mockReset().mockReturnValue({
      result: Promise.resolve({ labels: Int32Array.from([1, 1, 1, 0, 2, 2, 2, 2, 2]), sizes: [3, 5], voxels: [3, 5] }),
      cancel: () => {},
    });
    writeResult.mockReset().mockResolvedValue({ status: "ok", segId: "new-1", before: { voxels: 8 }, after: { voxels: 5 } });
    await open();
    const set = async (id: string, value: string) => {
      const input = el<HTMLInputElement>(id) as HTMLInputElement | HTMLSelectElement;
      const proto = input.tagName === "SELECT" ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
      act(() => {
        Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(input, value);
        input.dispatchEvent(new Event(input.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
      });
      await wait();
    };
    localStorage.removeItem("graphy.morph.islandMin.mm2");
    await set("morph-op", "islandsSmall");
    expect(el("morph-island-unit")!.textContent).toBe("mm²");
    expect(el<HTMLInputElement>("morph-island-min")!.value).toBe("");
    expect(el<HTMLButtonElement>("morph-run")!.disabled).toBe(true);
    await set("morph-island-min", "4");
    expect(el("morph-island-preview")!.dataset.removedVoxels).toBe("3");
    await set("morph-island-min", "3");
    expect(el("morph-island-preview")!.dataset.removed).toBe("0");
    expect(el<HTMLButtonElement>("morph-run")!.disabled).toBe(true);
    await set("morph-island-min", "4");
    await click("morph-run");
    expect(runShapeFilter).toHaveBeenCalledTimes(1);
    expect([...writeResult.mock.calls[0][1]]).toEqual([0, 0, 0, 0, 1, 1, 1, 1, 1]);
    expect(writeResult.mock.calls[0][2].output).toBe("new");
  });
});
