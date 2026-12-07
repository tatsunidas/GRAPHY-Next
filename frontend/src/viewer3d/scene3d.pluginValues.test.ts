/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// プラグインが頂点ごとに渡した値の色分け: 貼る・NaN はグレー・置き換え・埋め込み禁止・頂点数の不一致・画像の値への切替。
import vtkSphereSource from "@kitware/vtk.js/Filters/Sources/SphereSource";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { VolumeGeom } from "../viewer/labelVolume";
import { applyPluginSurfaces, polydataFromEntry } from "./pluginSurfaceScene";
import { closePluginSurfaceChannel, nextPluginSurfaceSeq, putPluginSurface, type PluginSurfaceEntry } from "./pluginSurfaceStore";
import {
  addPluginSurfaceObject, applySurfaceValues, canApplyPluginValues, clearSurfaceValues, findPluginSurfaceByKey, readSceneActorStates,
  removeObject, resetScene, setObjectDisplayMode, setSurfaceValueSource,
} from "./scene3d";
import { clearSceneObjects, getSceneObject, getSceneObjects } from "./scene3dStore";
import { clearUndo, undo } from "./undoStore";
import { NO_VALUE_RGB, rampColor } from "./vesselColorMap";

const N = 24;
const geom: VolumeGeom = { dims: [N, N, N], spacing: [1, 1, 1], origin: [0, 0, 0], direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
const scalars = (() => {
  const a = new Float32Array(N * N * N);
  for (let k = 0; k < N; k++) for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) a[k * N * N + j * N + i] = i;
  return a;
})();
const info = (over = {}) => ({ key: "k", label: "骨の厚さ", unit: "mm", producer: { id: "p", name: "厚みプラグイン", version: "1.0" }, ...over });
const sphere = () => vtkSphereSource.newInstance({ radius: 5, center: [12, 12, 12], thetaResolution: 16, phiResolution: 16 }).getOutputData();
const state = (id: string) => readSceneActorStates().find((s) => s.id === id)!;
const px = (c: number[]) => c.map((v) => Math.round(v * 255));
/** 頂点の座標から決まる値（y 座標）。 */
const yValues = (pd: ReturnType<typeof sphere>) => {
  const p = pd.getPoints().getData() as Float32Array;
  return Float32Array.from({ length: p.length / 3 }, (_, i) => p[i * 3 + 1]);
};

beforeEach(() => { clearSceneObjects(); clearUndo(); setSurfaceValueSource(() => ({ scalars, geom, unit: "HU" })); });
afterEach(() => { resetScene(); clearSceneObjects(); clearUndo(); closePluginSurfaceChannel(); setSurfaceValueSource(null); });

describe("プラグインの頂点ごとの値", () => {
  it("貼ると、各頂点の色は渡した値を範囲で正規化した帯の色・単位と出自はプラグインのもの", () => {
    const pd = sphere();
    const vals = yValues(pd);
    const id = addPluginSurfaceObject({ polydata: pd, values: vals, info: info() })!;
    expect(id).toBeTruthy();
    const o = getSceneObject(id)!;
    expect(o.name).toBe("骨の厚さ");
    expect(o.surfaceValues).toMatchObject({ source: "plugin", unit: "mm", auto: true, count: vals.length, finiteCount: vals.length });
    const [lo, hi] = o.surfaceValues!.range;
    expect(lo).toBeCloseTo(Math.min(...vals), 4);
    expect(hi).toBeCloseTo(Math.max(...vals), 4);
    const st = state(id);
    expect(st.scalarVisibility).toBe(true);
    expect(st.valueColorCount).toBe(st.inputPointCount);
    const arr = pd.getPointData().getArrayByName("SurfaceValueColors").getData() as ArrayLike<number>;
    for (const i of [0, 7, 30, vals.length - 1]) {
      expect([arr[i * 3], arr[i * 3 + 1], arr[i * 3 + 2]]).toEqual(px([...rampColor((vals[i] - lo) / (hi - lo))]));
    }
  });
  it("NaN の頂点はグレー（補間で埋めない）・凡例の件数は値あり／値なし", () => {
    const pd = sphere();
    const vals = yValues(pd);
    vals[3] = NaN; vals[10] = NaN;
    const id = addPluginSurfaceObject({ polydata: pd, values: vals, info: info() })!;
    expect(getSceneObject(id)!.surfaceValues).toMatchObject({ count: vals.length, finiteCount: vals.length - 2 });
    const arr = pd.getPointData().getArrayByName("SurfaceValueColors").getData() as ArrayLike<number>;
    for (const i of [3, 10]) expect([arr[i * 3], arr[i * 3 + 1], arr[i * 3 + 2]]).toEqual(px([...NO_VALUE_RGB]));
    expect([arr[0], arr[1], arr[2]]).not.toEqual(px([...NO_VALUE_RGB])); // 値のある頂点はグレーでない
  });
  it("負例: 頂点数と値の数が違う・有限値が無い・範囲が使えない → 物体を足さず null", () => {
    const pd = sphere();
    const n = pd.getNumberOfPoints();
    expect(addPluginSurfaceObject({ polydata: pd, values: new Float32Array(n - 1).fill(1), info: info() })).toBeNull();
    expect(addPluginSurfaceObject({ polydata: pd, values: new Float32Array(n).fill(NaN), info: info() })).toBeNull();
    expect(addPluginSurfaceObject({ polydata: pd, values: new Float32Array(n).fill(2), info: info() })).toBeNull(); // 自動の範囲が退化
    expect(addPluginSurfaceObject({ polydata: pd, values: yValues(pd), info: info({ range: [3, 3] }) })).toBeNull();
    expect(getSceneObjects()).toHaveLength(0);
  });
  it("同じ key は置き換え（物体は 1 つ・色が変わる）。使えない値での置き換えは、いまの物体を壊さない", () => {
    const a = addPluginSurfaceObject({ polydata: sphere(), values: yValues(sphere()), info: info() })!;
    const pd2 = sphere();
    const v2 = yValues(pd2).map((y) => -y);
    const b = addPluginSurfaceObject({ polydata: pd2, values: Float32Array.from(v2), info: info({ range: [-20, 0] }) })!;
    expect(b).not.toBe(a);
    expect(getSceneObjects().filter((o) => o.pluginValues?.key === "k")).toHaveLength(1);
    expect(findPluginSurfaceByKey("k")).toBe(b);
    expect(getSceneObject(b)!.surfaceValues!.range).toEqual([-20, 0]);
    expect(addPluginSurfaceObject({ polydata: sphere(), values: new Float32Array(3), info: info() })).toBeNull();
    expect(findPluginSurfaceByKey("k")).toBe(b); // 失敗した置き換えで消えていない
  });
  it("埋め込み（クリップ）にできない（切り口の頂点に値が無い）。画像の値へ切り替えると埋め込みにできる", () => {
    const pd = sphere();
    const id = addPluginSurfaceObject({ polydata: pd, values: yValues(pd), info: info() })!;
    setObjectDisplayMode(id, "embedded");
    expect(getSceneObject(id)!.displayMode).toBe("float");
    expect(applySurfaceValues(id)).toBe(true); // 画像の値
    expect(getSceneObject(id)!.surfaceValues!.source).toBe("image");
    setObjectDisplayMode(id, "embedded");
    expect(getSceneObject(id)!.displayMode).toBe("embedded");
  });
  it("画像の値 → プラグインの値へ戻せる・単色 → プラグインの値・undo", () => {
    const pd = sphere();
    const id = addPluginSurfaceObject({ polydata: pd, values: yValues(pd), info: info() })!;
    expect(canApplyPluginValues(id)).toBe(true);
    applySurfaceValues(id);
    expect(getSceneObject(id)!.surfaceValues!.unit).toBe("HU");
    expect(applySurfaceValues(id, undefined, "plugin")).toBe(true);
    expect(getSceneObject(id)!.surfaceValues).toMatchObject({ source: "plugin", unit: "mm" });
    clearSurfaceValues(id);
    expect(getSceneObject(id)!.surfaceValues).toBeUndefined();
    expect(state(id).scalarVisibility).toBe(false);
    undo();
    expect(getSceneObject(id)!.surfaceValues).toMatchObject({ source: "plugin" });
  });
  it('"image" 指定は、表示中の画像の値（x 座標の場）を貼る。供給元が無ければ断る', () => {
    const id = addPluginSurfaceObject({ polydata: sphere(), values: "image", info: info() })!;
    expect(getSceneObject(id)!.surfaceValues).toMatchObject({ source: "image", unit: "HU" });
    removeObject(id);
    setSurfaceValueSource(null);
    expect(addPluginSurfaceObject({ polydata: sphere(), values: "image", info: info({ key: "k2" }) })).toBeNull();
  });
  it("供給元（画像）が無くなっても、プラグインの値は残る", () => {
    const pd = sphere();
    const id = addPluginSurfaceObject({ polydata: pd, values: yValues(pd), info: info() })!;
    setSurfaceValueSource(null);
    expect(applySurfaceValues(id, undefined, "plugin")).toBe(true);
    expect(getSceneObject(id)!.surfaceValues?.source).toBe("plugin");
  });
});

describe("ストア → シーン", () => {
  const entry = (over: Partial<PluginSurfaceEntry> = {}): PluginSurfaceEntry => {
    const pd = sphere();
    const pts = new Float32Array(pd.getPoints().getData() as Float32Array);
    const polys = pd.getPolys().getData() as Uint32Array;
    const tri: number[] = [];
    for (let i = 0; i < polys.length; i += 4) tri.push(polys[i + 1], polys[i + 2], polys[i + 3]);
    return { key: "k", seriesUid: "S1", points: pts, triangles: new Uint32Array(tri), values: yValues(pd), label: "L", unit: "mm", producer: { id: "p", name: "P", version: "1" }, seq: nextPluginSurfaceSeq(), ...over };
  };
  it("自分のシリーズ向けだけ足し、同じ seq は二度足さず、新しい seq は置き換える", () => {
    const applied = new Map<string, number>();
    putPluginSurface(entry());
    putPluginSurface(entry({ key: "other", seriesUid: "S2" }));
    expect(applyPluginSurfaces("S1", applied)).toBe(1);
    expect(applyPluginSurfaces("S1", applied)).toBe(0);
    expect(getSceneObjects()).toHaveLength(1);
    putPluginSurface(entry({ label: "L2" }));
    expect(applyPluginSurfaces("S1", applied)).toBe(1);
    expect(getSceneObjects().map((o) => o.name)).toEqual(["L2"]);
  });
  it("polydataFromEntry は頂点の並びを保つ（値の対応を壊さない）", () => {
    const e = entry();
    const pd = polydataFromEntry(e);
    expect(pd.getNumberOfPoints()).toBe(e.points.length / 3);
    expect(Array.from(pd.getPoints().getData() as Float32Array).slice(0, 9)).toEqual(Array.from(e.points.slice(0, 9)));
  });
});
