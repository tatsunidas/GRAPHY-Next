// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 「描き方」の DOM の煙テスト: 既定のまま開く → 物体を選ぶ → 線 → 面、2 物体で片方だけが変わる。
import vtkSphereSource from "@kitware/vtk.js/Filters/Sources/SphereSource";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Centerline3D } from "../viewer/centerline";
import type { LabelVolume } from "../viewer/labelVolume";
import { I18nProvider } from "../i18n/i18n";
import { SceneObjectPanel } from "./SceneObjectPanel";
import { addCenterlineObject, addMeshObject, addPluginLinesObject, addRoiObject, getCenterlinePoints, readSceneActorStates } from "./scene3d";
import { clearSceneObjects, getSceneObject } from "./scene3dStore";
import { clearUndo, undo } from "./undoStore";
import { cutVolumeByRoi } from "./Viewer3DVolumeCutPanel";
import { VolumeCutController } from "./volumeCutController";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: Root;
const q = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const sphere = (r: number) => vtkSphereSource.newInstance({ radius: r }).getOutputData();
const actorRep = (id: string) => readSceneActorStates().find((s) => s.id === id)!.actorRepresentation;

async function mount() {
  await act(async () => {
    root.render(createElement(I18nProvider, null, createElement(SceneObjectPanel, { geom: null })));
  });
}
const click = async (el: HTMLElement) => {
  await act(async () => {
    el.click();
  });
};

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
  clearSceneObjects();
  clearUndo();
});

describe("SceneObjectPanel の描き方（煙テスト）", () => {
  it("物体を選ぶまでは出ない。既定のまま選ぶと［面］が押され、［線］→［面］で store とアクターが変わる", async () => {
    const a = addMeshObject(sphere(10))!;
    await mount();
    expect(q("scene3d-repr-wireframe")).toBeNull();
    await click(q(`scene3d-row-${a}`)!);
    const surface = q("scene3d-repr-surface")!;
    const wire = q("scene3d-repr-wireframe")!;
    expect(q("scene3d-repr-points")).not.toBeNull();
    expect(surface.textContent).toBe("面");
    expect(actorRep(a)).toBe(2);
    const activeBg = surface.style.background;
    expect(wire.style.background).not.toBe(activeBg); // 既定は［面］が押された見た目
    await click(wire);
    expect(getSceneObject(a)!.representation).toBe("wireframe");
    expect(actorRep(a)).toBe(1);
    expect(q("scene3d-repr-wireframe")!.style.background).toBe(activeBg);
    expect(q("scene3d-repr-surface")!.style.background).not.toBe(activeBg);
    await click(q("scene3d-repr-surface")!);
    expect(actorRep(a)).toBe(2);
  });

  it("2 物体: 1 つ目を線にしても 2 つ目は面のまま。2 つ目を選ぶと［面］が押された状態", async () => {
    const a = addMeshObject(sphere(10))!;
    const b = addMeshObject(sphere(5))!;
    await mount();
    await click(q(`scene3d-row-${a}`)!);
    await click(q("scene3d-repr-wireframe")!);
    await click(q(`scene3d-row-${b}`)!); // 選択が b に移る
    expect(actorRep(a)).toBe(1);
    expect(actorRep(b)).toBe(2);
    expect(q("scene3d-repr-surface")!.style.background).not.toBe(q("scene3d-repr-wireframe")!.style.background);
    expect(getSceneObject(b)!.representation).toBe("surface");
  });

  it("ROI を選ぶと［内側を切る］［外側を切る］が出る。既定のまま押すと切れて、文の件数が配列と一致し、Ctrl+Z 相当で戻る", async () => {
    const dims: [number, number, number] = [8, 8, 8];
    const geom = { dims, spacing: [1, 1, 1] as [number, number, number], origin: [0, 0, 0] as [number, number, number], direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
    const data = new Uint8Array(512);
    let roiVoxels = 0;
    for (let k = 2; k < 6; k++) for (let j = 2; j < 6; j++) for (let i = 2; i < 6; i++) { data[(k * 8 + j) * 8 + i] = 1; roiVoxels++; }
    const lv: LabelVolume = { geom, data, voxelMm3: 1 };
    const id = addRoiObject(lv)!;
    let view = Float32Array.from({ length: 512 }, (_, i) => i + 5);
    const src = view.slice();
    const controller = new VolumeCutController({
      geom, voxelMm3: 1, getData: () => view as never, setData: (d) => (view = d as never),
      original: (i) => src[i], sourceArray: () => src, scale: () => 1, commit: () => undefined,
    });
    await act(async () => {
      root.render(createElement(I18nProvider, null, createElement(SceneObjectPanel, {
        geom: null,
        onCutByRoi: (rid: string, how: "inside" | "outside") => cutVolumeByRoi(controller, rid, how),
        cutByRoiState: { usable: true, busy: false },
      })));
    });
    expect(q("scene3d-cut-roi-inside")).toBeNull();
    await click(q(`scene3d-row-${id}`)!);
    expect(q("scene3d-cut-roi-outside")).not.toBeNull();
    await click(q("scene3d-cut-roi-inside")!);
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    const n = Number(q("scene3d-cut-roi-message")!.textContent!.match(/^([\d,]+) /)![1].replace(/,/g, ""));
    expect(n).toBe(roiVoxels);
    expect(Array.from(view).filter((v, i) => v !== src[i])).toHaveLength(roiVoxels);
    expect(view[(3 * 8 + 3) * 8 + 3]).toBe(Math.min(...src));
    expect(view[0]).toBe(src[0]);
    undo();
    expect(Array.from(view)).toEqual(Array.from(src));
  });

  it("中心線を選ぶと［Virtual endoscopy で開く］が出る（3D ビューアの内視鏡の入口は無い）。押すと、中心線の id と名前が渡る。開けないときは理由を出す", async () => {
    const pts: [number, number, number][] = [[0, 0, 0], [10, 2, 0], [20, 0, 5]];
    const cl = new Centerline3D();
    for (const p of pts) cl.addControlPoint(p);
    const id = addCenterlineObject(cl, { name: "気管の中心線" })!;
    const mesh = addMeshObject(sphere(10))!;
    expect(getCenterlinePoints(id)).toEqual(pts);
    expect(getCenterlinePoints(mesh)).toBeNull(); // 負例: 中心線でない物体
    let answer: "ok" | "no-series" | "no-path" | "failed" = "ok";
    const onOpen = vi.fn(async () => answer);
    await act(async () => {
      root.render(createElement(I18nProvider, null, createElement(SceneObjectPanel, { geom: null, onOpenVirtualEndo: onOpen })));
    });
    await click(q(`scene3d-row-${mesh}`)!);
    expect(q("scene3d-open-virtualendo")).toBeNull(); // 負例: 中心線でなければ出ない
    await click(q(`scene3d-row-${id}`)!);
    const btn = q("scene3d-open-virtualendo")!;
    expect(btn.textContent).toBe("Virtual endoscopy で開く");
    expect(q("scene3d-endopath-toggle")).toBeNull();
    expect(host.textContent).not.toContain("▶ 内視鏡");
    expect(host.textContent).not.toContain("手動内視鏡経路");
    await click(btn);
    expect(onOpen).toHaveBeenCalledWith(id, "気管の中心線");
    expect(host.textContent).not.toContain("開けません");
    answer = "no-series";
    await click(btn);
    expect(host.textContent).toContain("開けません: 複数のシリーズを連結した表示です");
    answer = "ok";
    await click(btn);
    expect(host.textContent).not.toContain("開けません"); // 次に開けたら、前の理由は消える
  });
  it("線の束を選ぶと、本数・点数・出自・色の説明・注記が出る。描き方・STL・値の色分けは出ず（表示モード＝浮き立たせ／埋め込みは出る）、色の欄は無効", async () => {
    const id = addPluginLinesObject({
      points: new Float32Array([0, 0, 0, 1, 0, 0, 2, 0, 0, 5, 5, 5, 5, 5, 9]),
      offsets: new Uint32Array([0, 3, 5]),
      colors: new Uint8Array(15).fill(200),
      info: { key: "k", label: "線維束（全脳）", producer: { id: "p", name: "追跡プラグイン", version: "0.1.0" }, colorSource: "direction", disclaimer: "研究用です。" },
    })!;
    const mesh = addMeshObject(sphere(10))!;
    await act(async () => {
      root.render(createElement(I18nProvider, null, createElement(SceneObjectPanel, { geom: null, onAnalyzeCenterline: () => undefined })));
    });
    const row = q(`scene3d-row-${id}`)!;
    expect(row.textContent).toBe("線線維束（全脳）"); // 種類の札＋名前
    expect(row.parentElement!.querySelector<HTMLInputElement>('input[type="color"]')!.disabled).toBe(true);
    await click(row);
    expect(q("scene3d-repr-wireframe")).toBeNull();
    expect(q("scene3d-values")).toBeNull();
    // 表示モード: 既定は浮き立たせ。埋め込みを押すと store が変わり、ヒントは線用の文。浮き立たせで戻る。
    expect(q("scene3d-displaymode-float")!.getAttribute("title")).toContain("線の束");
    expect(getSceneObject(id)!.displayMode).toBe("float");
    await click(q("scene3d-displaymode-embedded")!);
    expect(getSceneObject(id)!.displayMode).toBe("embedded");
    expect(q("scene3d-displaymode-embedded")!.getAttribute("title")).toContain("線も一緒に切る");
    await click(q("scene3d-displaymode-float")!);
    expect(getSceneObject(id)!.displayMode).toBe("float");
    expect(host.textContent).not.toContain("STL を書き出し");
    expect(host.textContent).not.toContain("中心線解析");
    expect(host.textContent).toContain("線の本数2");
    expect(host.textContent).toContain("点の数5");
    expect(q("scene3d-lines-from")!.textContent).toBe("プラグイン 追跡プラグイン 0.1.0 が渡した線");
    expect(q("scene3d-lines-info")!.textContent).toContain("左右＝赤、前後＝緑、頭足＝青");
    expect(q("scene3d-lines-disclaimer")!.textContent).toBe("研究用です。");
    // 表示の切替は効く。
    const vis = row.parentElement!.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await click(vis);
    expect(readSceneActorStates().find((x) => x.id === id)!.visible).toBe(false);
    // 対照: メッシュを選ぶと、表示モードと描き方が出る。
    await click(q(`scene3d-row-${mesh}`)!);
    expect(q("scene3d-displaymode-embedded")).not.toBeNull();
    expect(q("scene3d-repr-wireframe")).not.toBeNull();
    expect(host.textContent).toContain("STL を書き出し");
    expect(host.textContent).toContain("中心線解析");
    expect(q("scene3d-lines-info")).toBeNull();
  });
});
