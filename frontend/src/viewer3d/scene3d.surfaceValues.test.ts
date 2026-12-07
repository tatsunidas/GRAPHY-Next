/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 表面の値の色分け: 貼る・戻す・undo/redo・なめらか表示で作り直した後の再標本化・クリップ後の切り口の色・供給元が無いとき。
import vtkSphereSource from "@kitware/vtk.js/Filters/Sources/SphereSource";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LabelVolume, VolumeGeom } from "../viewer/labelVolume";
import {
  addMeshObject, addRoiObject, applySurfaceValues, canApplySurfaceValues, clearSurfaceValues, readSceneActorStates,
  readSurfaceValueSamples, removeObject, setClipContext, setObjectDisplayMode, setRoiSmooth, setSurfaceValueSource,
  resetScene, updateClip,
} from "./scene3d";
import { clearSceneObjects, getSceneObject } from "./scene3dStore";
import { clearUndo, redo, undo } from "./undoStore";
import { NO_VALUE_RGB, rampColor } from "./vesselColorMap";

const N = 24;
const geom: VolumeGeom = { dims: [N, N, N], spacing: [1, 1, 1], origin: [0, 0, 0], direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
/** 値＝world の x 座標（線形の場）。 */
const scalars = (() => {
  const a = new Float32Array(N * N * N);
  for (let k = 0; k < N; k++) for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) a[k * N * N + j * N + i] = i;
  return a;
})();
const source = () => ({ scalars, geom, unit: "HU" });

const sphere = (cx: number, r: number) =>
  vtkSphereSource.newInstance({ radius: r, center: [cx, 12, 12], thetaResolution: 20, phiResolution: 20 }).getOutputData();
const state = (id: string) => readSceneActorStates().find((s) => s.id === id)!;
const px = (c: number[]) => c.map((v) => Math.round(v * 255));

function block(): LabelVolume {
  const data = new Uint8Array(N * N * N);
  for (let k = 8; k < 16; k++) for (let j = 8; j < 16; j++) for (let i = 6; i < 18; i++) data[k * N * N + j * N + i] = 1;
  return { geom, data, voxelMm3: 1 };
}

beforeEach(() => {
  clearSceneObjects();
  clearUndo();
  setSurfaceValueSource(source);
});
afterEach(() => {
  vi.useRealTimers();
  resetScene();
  clearSceneObjects();
  clearUndo();
  setSurfaceValueSource(null);
});

describe("値の色分け（メッシュ）", () => {
  it("供給元が無ければ貼れず、物体は変わらない", () => {
    setSurfaceValueSource(null);
    const id = addMeshObject(sphere(12, 5))!;
    expect(canApplySurfaceValues(id)).toBe(false);
    expect(applySurfaceValues(id)).toBe(false);
    expect(getSceneObject(id)!.surfaceValues).toBeUndefined();
    expect(state(id).scalarVisibility).toBe(false);
  });

  it("貼ると頂点ごとの色になり、値は位置の線形の場と一致し、端の頂点は赤と青になる", () => {
    const id = addMeshObject(sphere(12, 5), { color: [0.2, 0.4, 0.6] })!;
    expect(state(id).scalarVisibility).toBe(false);
    expect(applySurfaceValues(id)).toBe(true);
    const sv = getSceneObject(id)!.surfaceValues!;
    expect(sv.auto).toBe(true);
    expect(sv.unit).toBe("HU");
    // 球の頂点は x 軸上の極を持たないので、範囲は 7〜17 の少し内側。
    expect(sv.range[0]).toBeCloseTo(7, 1);
    expect(sv.range[1]).toBeCloseTo(17, 1);
    expect(sv.finiteCount).toBe(sv.count);
    const st = state(id);
    expect(st.scalarVisibility).toBe(true);
    expect(st.valueColorCount).toBe(st.inputPointCount);
    const s = readSurfaceValueSamples(id, 50)!;
    s.points.forEach((p, i) => expect(s.values[i]).toBeCloseTo(p[0], 3));
    // 各頂点の色は、その頂点の値を範囲で正規化して赤→青の帯に当てた色と一致する（下端が赤・上端が青）。
    const [lo, hi] = sv.range;
    s.values.forEach((v, i) => expect(s.colors[i]).toEqual(px([...rampColor((v - lo) / (hi - lo))])));
    const iMin = s.values.indexOf(Math.min(...s.values));
    const iMax = s.values.indexOf(Math.max(...s.values));
    expect(s.colors[iMin][0]).toBeGreaterThan(s.colors[iMin][2]); // 低い側は赤みが強い
    expect(s.colors[iMax][2]).toBeGreaterThan(s.colors[iMax][0]); // 高い側は青みが強い
  });

  it("手入力の範囲に変えると色が変わる（反転した範囲は拒否＝物体は変わらない）", () => {
    const id = addMeshObject(sphere(12, 5))!;
    applySurfaceValues(id);
    const before = readSurfaceValueSamples(id, 20)!.colors;
    expect(applySurfaceValues(id, [0, 24])).toBe(true);
    expect(getSceneObject(id)!.surfaceValues!.auto).toBe(false);
    expect(getSceneObject(id)!.surfaceValues!.range).toEqual([0, 24]);
    expect(readSurfaceValueSamples(id, 20)!.colors).not.toEqual(before);
    expect(applySurfaceValues(id, [10, 10])).toBe(false);
    expect(getSceneObject(id)!.surfaceValues!.range).toEqual([0, 24]);
  });

  it("単色に戻すと元の色に戻り、undo/redo で行き来できる。他の物体は変わらない", () => {
    const a = addMeshObject(sphere(12, 5), { color: [1, 0, 0] })!;
    const b = addMeshObject(sphere(8, 3), { color: [0, 1, 0] })!;
    const bBefore = state(b);
    applySurfaceValues(a);
    clearSurfaceValues(a);
    expect(state(a).scalarVisibility).toBe(false);
    expect(state(a).color).toEqual([1, 0, 0]);
    expect(getSceneObject(a)!.surfaceValues).toBeUndefined();
    undo();
    expect(state(a).scalarVisibility).toBe(true);
    expect(getSceneObject(a)!.surfaceValues).toBeDefined();
    redo();
    expect(state(a).scalarVisibility).toBe(false);
    undo();
    undo();
    expect(state(a).scalarVisibility).toBe(false);
    expect(state(b)).toEqual(bBefore);
  });

  it("ボリュームの外の頂点は値なし（NaN）で、色はグレー・値ありの数と合計が合う", () => {
    const id = addMeshObject(sphere(22, 5))!; // x が 23 を超える頂点が外
    expect(applySurfaceValues(id)).toBe(true);
    const sv = getSceneObject(id)!.surfaceValues!;
    expect(sv.finiteCount).toBeLessThan(sv.count);
    expect(sv.finiteCount).toBeGreaterThan(0);
    const s = readSurfaceValueSamples(id, 400)!;
    const out = s.values.map((v, i) => [v, i] as const).filter(([v]) => Number.isNaN(v));
    expect(out.length).toBeGreaterThan(0);
    for (const [, i] of out) expect(s.colors[i]).toEqual(px([...NO_VALUE_RGB]));
  });

  it("全部が値なし（物体がボリュームの外）なら貼らず、色分けは出ない", () => {
    const id = addMeshObject(sphere(100, 3))!;
    expect(applySurfaceValues(id)).toBe(false);
    expect(getSceneObject(id)!.surfaceValues).toBeUndefined();
    expect(state(id).scalarVisibility).toBe(false);
  });

  it("削除して undo しても色分けが残る", () => {
    const id = addMeshObject(sphere(12, 5))!;
    applySurfaceValues(id);
    removeObject(id);
    undo();
    expect(getSceneObject(id)!.surfaceValues).toBeDefined();
    expect(state(id).scalarVisibility).toBe(true);
  });
});

describe("値の色分け（ROI の作り直し・クリップ）", () => {
  it("なめらか表示の切替でメッシュが作り直されても、新しい頂点で標本化し直される", () => {
    const id = addRoiObject(block())!;
    expect(applySurfaceValues(id)).toBe(true);
    const p0 = readSurfaceValueSamples(id, 40)!.points;
    setRoiSmooth(id, true);
    const sv = getSceneObject(id)!.surfaceValues!;
    const st = state(id);
    const s1 = readSurfaceValueSamples(id, 40)!;
    expect(s1.points).not.toEqual(p0); // 頂点が動いている（作り直された）
    expect(sv.count).toBe(st.inputPointCount);
    expect(st.valueColorCount).toBe(st.inputPointCount);
    const s = readSurfaceValueSamples(id, 40)!;
    s.points.forEach((p, i) => expect(s.values[i]).toBeCloseTo(p[0], 3));
  });

  it("供給元が無くなった後に作り直すと、色分けは外れて単色に戻る（古い色を残さない）", () => {
    const id = addRoiObject(block())!;
    applySurfaceValues(id);
    setSurfaceValueSource(null);
    setRoiSmooth(id, true);
    expect(getSceneObject(id)!.surfaceValues).toBeUndefined();
    expect(state(id).scalarVisibility).toBe(false);
  });

  it("埋め込み表示でクリップ箱を絞ると、切り口の頂点にも位置どおりの色が乗る", () => {
    vi.useFakeTimers();
    const id = addRoiObject(block())!;
    setClipContext(geom);
    applySurfaceValues(id);
    setObjectDisplayMode(id, "embedded");
    updateClip([0, N - 1, 0, N - 1, 0, 11]); // z を 11 で切る（block は z 8〜15）
    vi.advanceTimersByTime(500);
    const st = state(id);
    const base = getSceneObject(id)!.surfaceValues!.count;
    expect(st.inputPointCount).not.toBe(base); // 切って別のメッシュが mapper に渡っている
    expect(st.scalarVisibility).toBe(true);
    expect(st.valueColorCount).toBe(st.inputPointCount); // 色の数が、いま使っている頂点の数と合う
  });
});
