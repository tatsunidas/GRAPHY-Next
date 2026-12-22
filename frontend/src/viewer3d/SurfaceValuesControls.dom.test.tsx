// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 「色: 単色／値」の DOM の煙テスト: 既定のまま物体を選ぶ → ［値（画像）］→ 凡例 → 範囲 → ［単色］。供給元が無いときはボタンが無効。
import vtkSphereSource from "@kitware/vtk.js/Filters/Sources/SphereSource";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { VolumeGeom } from "../viewer/labelVolume";
import { I18nProvider } from "../i18n/i18n";
import { SceneObjectPanel } from "./SceneObjectPanel";
import { addMeshObject, addPluginSurfaceObject, readSceneActorStates, resetScene, setSurfaceValueSource } from "./scene3d";
import { clearSceneObjects, getSceneObject } from "./scene3dStore";
import { clearUndo } from "./undoStore";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const N = 24;
const geom: VolumeGeom = { dims: [N, N, N], spacing: [1, 1, 1], origin: [0, 0, 0], direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
const scalars = (() => {
  const a = new Float32Array(N * N * N);
  for (let k = 0; k < N; k++) for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) a[k * N * N + j * N + i] = i;
  return a;
})();

let host: HTMLElement;
let root: Root;
const q = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const sphere = () => vtkSphereSource.newInstance({ radius: 5, center: [12, 12, 12] }).getOutputData();
const click = async (el: HTMLElement) => {
  await act(async () => {
    el.click();
  });
};
async function mount() {
  await act(async () => {
    root.render(createElement(I18nProvider, null, createElement(SceneObjectPanel, { geom })));
  });
}

beforeEach(() => {
  localStorage.setItem("graphy.locale", "ja");
  clearSceneObjects();
  clearUndo();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  resetScene();
  clearSceneObjects();
  clearUndo();
  setSurfaceValueSource(null);
});

describe("SurfaceValuesControls（煙テスト）", () => {
  it("既定のまま選ぶと［単色］が押されている。［値（画像）］で凡例（範囲・単位）が出て、［単色］で消える", async () => {
    setSurfaceValueSource(() => ({ scalars, geom, unit: "HU" }));
    const id = addMeshObject(sphere())!;
    await mount();
    await click(q(`scene3d-row-${id}`)!);
    const solid = q("scene3d-color-solid")!;
    const values = q("scene3d-color-values")!;
    expect(solid.textContent).toBe("単色");
    expect(q("scene3d-values-legend")).toBeNull();
    const active = solid.style.background;
    expect(values.style.background).not.toBe(active);
    expect((values as HTMLButtonElement).disabled).toBe(false);
    await click(values);
    expect(getSceneObject(id)!.surfaceValues).toBeDefined();
    expect(readSceneActorStates().find((s) => s.id === id)!.scalarVisibility).toBe(true);
    expect(q("scene3d-values-legend")).not.toBeNull();
    expect(q("scene3d-values-legend-max")!.textContent).toContain("HU");
    expect(q("scene3d-values-min")).not.toBeNull();
    expect(q("scene3d-color-values")!.style.background).toBe(active);
    await click(q("scene3d-color-solid")!);
    expect(q("scene3d-values-legend")).toBeNull();
    expect(readSceneActorStates().find((s) => s.id === id)!.scalarVisibility).toBe(false);
  });

  it("手入力の範囲が反転していると、理由が出て色分けは変わらない", async () => {
    setSurfaceValueSource(() => ({ scalars, geom, unit: "HU" }));
    const id = addMeshObject(sphere())!;
    await mount();
    await click(q(`scene3d-row-${id}`)!);
    await click(q("scene3d-color-values")!);
    const before = getSceneObject(id)!.surfaceValues!.range;
    const lo = q("scene3d-values-min") as HTMLInputElement;
    const hi = q("scene3d-values-max") as HTMLInputElement;
    const setVal = (el: HTMLInputElement, v: string) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, v);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    };
    await act(async () => {
      setVal(lo, "20");
      setVal(hi, "5");
    });
    await act(async () => {
      hi.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      hi.blur();
    });
    expect(q("scene3d-values-msg")).not.toBeNull();
    expect(getSceneObject(id)!.surfaceValues!.range).toEqual(before);
  });

  it("供給元が無いときは［値（画像）］が無効で、理由が title に出る", async () => {
    setSurfaceValueSource(null);
    const id = addMeshObject(sphere())!;
    await mount();
    await click(q(`scene3d-row-${id}`)!);
    const values = q("scene3d-color-values") as HTMLButtonElement;
    expect(values.disabled).toBe(true);
    expect(values.title).toContain("貼れません");
  });

  it("プラグインの値の物体: 既定のまま選ぶと［値（プラグイン名）］が押され、出自・注記・単位が出る。［値（画像）］へ切り替え→戻せる。埋め込みは押せない", async () => {
    setSurfaceValueSource(() => ({ scalars, geom, unit: "HU" }));
    const pd = sphere();
    const p = pd.getPoints().getData() as Float32Array;
    const vals = Float32Array.from({ length: p.length / 3 }, (_, i) => p[i * 3 + 1]);
    const id = addPluginSurfaceObject({
      polydata: pd,
      values: vals,
      info: { key: "k", label: "骨の厚さ", unit: "mm", producer: { id: "p", name: "厚みプラグイン", version: "1.2" }, disclaimer: "研究用の参考値です" },
    })!;
    await mount();
    await click(q(`scene3d-row-${id}`)!);
    const plug = q("scene3d-color-plugin") as HTMLButtonElement;
    expect(plug.textContent).toContain("厚みプラグイン");
    expect(plug.style.background).not.toBe(q("scene3d-color-values")!.style.background); // 押されているのはプラグインの値の方
    expect(q("scene3d-values-legend-max")!.textContent).toContain("mm");
    expect(q("scene3d-values-provenance")!.textContent).toContain("厚みプラグイン 1.2");
    expect(q("scene3d-values-disclaimer")!.textContent).toBe("研究用の参考値です");
    const embedded = Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.title.includes("埋め込み（クリップ）にできません"));
    expect(embedded?.disabled).toBe(true);
    await click(q("scene3d-color-values")!);
    expect(getSceneObject(id)!.surfaceValues!.source).toBe("image");
    expect(q("scene3d-values-legend-max")!.textContent).toContain("HU");
    expect(q("scene3d-values-provenance")).not.toBeNull(); // 出自は切り替えても残る
    await click(q("scene3d-color-plugin")!);
    expect(getSceneObject(id)!.surfaceValues!.source).toBe("plugin");
    expect(q("scene3d-values-legend-max")!.textContent).toContain("mm");
  });
});
