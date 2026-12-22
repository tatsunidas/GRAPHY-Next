/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// プラグインの線の束の描き方: MIP・MinIP は重ね描き（layer 1）、スラブは厚みの外を 2 枚の面で切る、それ以外は従来の同じレンダラ。
import vtkRenderer from "@kitware/vtk.js/Rendering/Core/Renderer";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addPluginLinesObject, attachSceneRenderer, readLinesProjectionState, removeObject, resetScene, setClipContext, setLinesProjection, setObjectDisplayMode, setOrthoSlice, setPluginClipPlanes, slabClipPlanes, updateClip } from "./scene3d";
import { clearSceneObjects } from "./scene3dStore";
import { clearUndo, undo } from "./undoStore";

type Fake = { base: unknown; layers: unknown[]; cam: { focal: number[]; dop: number[]; cbs: (() => void)[] }; renders: { n: number } };
function setup(): Fake {
  const real = vtkRenderer.newInstance();
  const layers: unknown[] = [];
  const cam = { focal: [0, 0, 0], dop: [0, 0, -1], cbs: [] as (() => void)[] };
  const camera = {
    getFocalPoint: () => cam.focal,
    getDirectionOfProjection: () => cam.dop,
    onModified: (cb: () => void) => { cam.cbs.push(cb); return { unsubscribe: () => { cam.cbs = cam.cbs.filter((c) => c !== cb); } }; },
  };
  const rw = { getNumberOfLayers: () => 2, setNumberOfLayers: () => undefined, addRenderer: (r: unknown) => layers.push(r), removeRenderer: (r: unknown) => { layers.splice(layers.indexOf(r), 1); } };
  const base = {
    addActor: (a: unknown) => real.addActor(a as never),
    removeActor: (a: unknown) => real.removeActor(a as never),
    getActors: () => real.getActors(),
    getRenderWindow: () => rw,
    getActiveCamera: () => camera,
  };
  const renders = { n: 0 };
  attachSceneRenderer({ renderer: base, render: () => { renders.n++; } });
  return { base, layers, cam, renders };
}
const add = () => addPluginLinesObject({
  points: new Float32Array([0, 0, 0, 1, 0, 0, 2, 0, 0]), offsets: new Uint32Array([0, 3]), colors: new Uint8Array(9).fill(255),
  info: { key: "k", label: "線維束", producer: { id: "p", name: "追跡", version: "1" }, colorSource: "direction" },
})!;

beforeEach(() => { clearSceneObjects(); clearUndo(); });
afterEach(() => { resetScene(); clearSceneObjects(); clearUndo(); });

describe("slabClipPlanes（純関数）", () => {
  it("焦点から視線の前後に厚み/2 の位置で、向きは内側（残す側）", () => {
    const [a, b] = slabClipPlanes([10, 20, 30], [0, 0, -2], 10);
    expect(a.origin).toEqual([10, 20, 35]); // 視線は -z。near 側の面（法線 = 視線）は焦点より視線の逆側（+z）に置く
    expect(a.normal).toEqual([0, 0, -1]);
    expect(b.origin).toEqual([10, 20, 25]);
    expect(b.normal).toEqual([0, 0, 1]);
  });
});

describe("線の束の描き方", () => {
  it("既定は depth: 線のアクターは本体のレンダラに 1 つ・重ね描きの層は無い・切る面は 0", () => {
    setup(); add();
    expect(readLinesProjectionState()).toMatchObject({ projection: { kind: "depth" }, overlayLayer: false, actorsInBase: 1, actorsInOverlay: 0, clipPlanes: [0] });
  });
  it("overlay で重ね描きの層へ移る・depth に戻すと本体のレンダラに戻り層が消える", () => {
    const f = setup(); add();
    setLinesProjection({ kind: "overlay" });
    expect(readLinesProjectionState()).toMatchObject({ overlayLayer: true, actorsInBase: 0, actorsInOverlay: 1, clipPlanes: [0] });
    expect(f.layers).toHaveLength(1);
    setLinesProjection({ kind: "depth" });
    expect(readLinesProjectionState()).toMatchObject({ overlayLayer: false, actorsInBase: 1, actorsInOverlay: 0 });
    expect(f.layers).toHaveLength(0);
  });
  it("slab は重ね描き＋面 2 枚。厚みを変えると付け直し、カメラが動くと面が追従し、depth で面が外れる", () => {
    const f = setup(); add();
    setLinesProjection({ kind: "slab", thicknessMm: 10 });
    expect(readLinesProjectionState()).toMatchObject({ actorsInOverlay: 1, clipPlanes: [2] });
    setLinesProjection({ kind: "slab", thicknessMm: 40 });
    expect(readLinesProjectionState().clipPlanes).toEqual([2]);
    expect(f.cam.cbs).toHaveLength(1);
    f.cam.focal = [5, 5, 5]; f.cam.cbs.forEach((cb) => cb());
    expect(readLinesProjectionState().clipPlanes).toEqual([2]);
    setLinesProjection({ kind: "overlay" });
    expect(readLinesProjectionState().clipPlanes).toEqual([0]);
    expect(f.cam.cbs).toHaveLength(0);
    setLinesProjection({ kind: "slab", thicknessMm: 10 });
    setLinesProjection({ kind: "depth" });
    expect(readLinesProjectionState()).toMatchObject({ actorsInBase: 1, actorsInOverlay: 0, clipPlanes: [0] });
  });
  it("overlay 中に線を足す・消す・Undo しても、正しいレンダラに入る（本体のレンダラに残らない）", () => {
    setup();
    setLinesProjection({ kind: "overlay" });
    const id = add();
    expect(readLinesProjectionState()).toMatchObject({ actorsInOverlay: 1, actorsInBase: 0 });
    removeObject(id);
    expect(readLinesProjectionState()).toMatchObject({ actorsInOverlay: 0, actorsInBase: 0 });
    undo();
    expect(readLinesProjectionState()).toMatchObject({ actorsInOverlay: 1, actorsInBase: 0 });
  });
  it("同じ指定は何もしない（描き直しを呼ばない）", () => {
    const f = setup(); add();
    setLinesProjection({ kind: "overlay" });
    const n = f.renders.n;
    setLinesProjection({ kind: "overlay" });
    expect(f.renders.n).toBe(n);
  });
});

describe("線の束のクリップへの追従（物体の「浮き立たせ」「埋め込み」）", () => {
  const geom = { dims: [10, 10, 10] as [number, number, number], spacing: [1, 1, 1] as [number, number, number], origin: [0, 0, 0] as [number, number, number], direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
  const crop = () => { setClipContext(geom); updateClip([2, 7, 0, 9, 0, 9]); };

  it("既定の浮き立たせは、クリップ箱が狭まっても線を切らない（切る面 0）", () => {
    setup(); add(); crop();
    expect(readLinesProjectionState()).toMatchObject({ displayModes: ["float"], clipPlanes: [0] });
  });
  it("埋め込みにするとクリップ箱の 6 枚で切り、浮き立たせに戻すと外れ、Undo で戻る", () => {
    setup(); const id = add(); crop();
    setObjectDisplayMode(id, "embedded");
    expect(readLinesProjectionState()).toMatchObject({ displayModes: ["embedded"], clipPlanes: [6] });
    setObjectDisplayMode(id, "float");
    expect(readLinesProjectionState().clipPlanes).toEqual([0]);
    undo();
    expect(readLinesProjectionState()).toMatchObject({ displayModes: ["embedded"], clipPlanes: [6] });
  });
  it("埋め込みでも、クリップが効いていなければ（全域）切る面は付かない", () => {
    setup(); const id = add(); setClipContext(geom); updateClip([0, 9, 0, 9, 0, 9]);
    setObjectDisplayMode(id, "embedded");
    expect(readLinesProjectionState().clipPlanes).toEqual([0]);
  });
  it("クリップ箱が変わると付け直し、解除すると外れる。プラグインのクリップ面も加わる", () => {
    setup(); const id = add(); setObjectDisplayMode(id, "embedded"); setClipContext(geom);
    updateClip([2, 7, 0, 9, 0, 9]);
    expect(readLinesProjectionState().clipPlanes).toEqual([6]);
    setPluginClipPlanes([{ origin: [5, 5, 5], normal: [1, 0, 0] }]);
    expect(readLinesProjectionState().clipPlanes).toEqual([7]);
    updateClip([0, 9, 0, 9, 0, 9]);
    expect(readLinesProjectionState().clipPlanes).toEqual([7]); // 箱は全域でも、プラグインの面が効いていれば切る（箱の 6 枚は全域の縁。ROI・メッシュの埋め込みと同じ）
    setPluginClipPlanes([]);
    expect(readLinesProjectionState().clipPlanes).toEqual([0]);
  });
  it("Ortho 中は埋め込みでも切らない", () => {
    setup(); const id = add(); crop(); setObjectDisplayMode(id, "embedded");
    setOrthoSlice(true, [1, 1, 1]);
    expect(readLinesProjectionState().clipPlanes).toEqual([0]);
    setOrthoSlice(false, null);
    expect(readLinesProjectionState().clipPlanes).toEqual([6]);
  });
  it("スラブ中の埋め込みは、スラブの 2 枚＋クリップ箱の 6 枚", () => {
    setup(); const id = add(); crop(); setObjectDisplayMode(id, "embedded");
    setLinesProjection({ kind: "slab", thicknessMm: 10 });
    expect(readLinesProjectionState().clipPlanes).toEqual([8]);
    setLinesProjection({ kind: "depth" });
    expect(readLinesProjectionState().clipPlanes).toEqual([6]);
  });
});
