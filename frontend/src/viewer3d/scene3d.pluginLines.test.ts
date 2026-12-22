/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// プラグインの線の束: 線のセルと点ごとの色で足す・置き換え・表面だけの機能の対象外・ストアからの取り込みと初回の表示。
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyPluginLines } from "./pluginLinesScene";
import { closePluginLinesChannel, nextPluginLinesSeq, putPluginLines, type PluginLinesEntry } from "./pluginLinesStore";
import {
  addPluginLinesObject, canApplySurfaceValues, findPluginLinesByKey, getObjectPolyData, pickSurfacePoint, readPluginLinesStates, readSceneActorStates,
  removeObject, resetScene, setObjectDisplayMode, setObjectRepresentation,
} from "./scene3d";
import { clearSceneObjects, getSceneObject, getSceneObjects } from "./scene3dStore";
import { clearUndo, undo } from "./undoStore";

// 2 本: x 方向 3 点（赤）、z 方向 2 点（青）。
const points = () => new Float32Array([0, 0, 0, 1, 0, 0, 2, 0, 0, 5, 5, 5, 5, 5, 9]);
const offsets = () => new Uint32Array([0, 3, 5]);
const colors = () => new Uint8Array([255, 0, 0, 255, 0, 0, 255, 0, 0, 0, 0, 255, 0, 0, 255]);
const info = (over = {}) => ({ key: "k", label: "線維束", producer: { id: "p", name: "追跡", version: "1.0" }, colorSource: "direction" as const, ...over });
const add = (over = {}) => addPluginLinesObject({ points: points(), offsets: offsets(), colors: colors(), info: info(over) });
const entry = (over: Partial<PluginLinesEntry> = {}): PluginLinesEntry => ({
  key: "k", seriesUid: "S1", points: points(), offsets: offsets(), colors: colors(), colorSource: "direction", view: "ortho",
  label: "線維束", producer: { id: "p", name: "追跡", version: "1.0" }, seq: nextPluginLinesSeq(), ...over,
});

beforeEach(() => { clearSceneObjects(); clearUndo(); });
afterEach(() => { resetScene(); clearSceneObjects(); clearUndo(); closePluginLinesChannel(); });

describe("プラグインの線の束", () => {
  it("線のセル（面なし）と点ごとの色で足す・本数と点数・出自を持つ", () => {
    const id = add()!;
    expect(id).toBeTruthy();
    const o = getSceneObject(id)!;
    expect(o.kind).toBe("lines");
    expect(o.name).toBe("線維束");
    expect(o.pluginLines).toMatchObject({ key: "k", lineCount: 2, pointCount: 5, colorSource: "direction", producer: { name: "追跡" } });
    const pd = getObjectPolyData(id);
    expect(Array.from(pd.getLines().getData() as Uint32Array)).toEqual([3, 0, 1, 2, 2, 3, 4]);
    expect(pd.getPolys().getData().length).toBe(0);
    const st = readSceneActorStates().find((s) => s.id === id)!;
    expect(st.scalarVisibility).toBe(true);
    expect(st.inputPointCount).toBe(5);
    const ls = readPluginLinesStates()[0];
    expect(ls).toMatchObject({ lineCount: 2, pointCount: 5, mapperPointCount: 5, mapperLineCells: 2, scalarVisibility: true, bounds: [0, 5, 0, 5, 0, 9] });
    expect(ls.samples[0].colors[0]).toEqual([255, 0, 0]);
    expect(ls.samples[1].colors[1]).toEqual([0, 0, 255]);
    expect(ls.samples[1].points[1]).toEqual([5, 5, 9]);
  });
  it("同じ key は置き換え（1 つのまま）・別の key は並ぶ・Undo で前の線に戻る", () => {
    const a = add()!;
    const b = addPluginLinesObject({ points: new Float32Array([0, 0, 0, 0, 3, 0]), offsets: new Uint32Array([0, 2]), colors: new Uint8Array([0, 255, 0, 0, 255, 0]), info: info() })!;
    expect(getSceneObjects().map((o) => o.id)).toEqual([b]);
    expect(findPluginLinesByKey("k")).toBe(b);
    expect(getSceneObject(b)!.pluginLines!.lineCount).toBe(1);
    add({ key: "other" });
    expect(getSceneObjects()).toHaveLength(2);
    undo(); // other を足したのを戻す
    undo(); // b を足したのを戻す
    undo(); // a を外したのを戻す
    expect(getSceneObjects().map((o) => o.id)).toEqual([a]);
  });
  it("負例: 形が合わないものは足さない（いまの線も壊さない）", () => {
    const keep = add()!;
    const bad = (p: Float32Array, o: Uint32Array, c: Uint8Array) => addPluginLinesObject({ points: p, offsets: o, colors: c, info: info() });
    expect(bad(new Float32Array(0), new Uint32Array([0, 0]), new Uint8Array(0))).toBeNull();
    expect(bad(points(), offsets(), new Uint8Array(3))).toBeNull(); // 色の数が違う
    expect(bad(points(), new Uint32Array([0, 3, 4]), colors())).toBeNull(); // 末尾が点数と違う
    expect(bad(points(), new Uint32Array([1, 3, 5]), colors())).toBeNull(); // 先頭が 0 でない
    expect(getSceneObjects().map((o) => o.id)).toEqual([keep]);
  });
  it("表面だけの機能の対象外: 描き方の切替・値の色分け・表面の点拾い（表示の埋め込みは、線は GPU の面で切る形で使える）", () => {
    const id = add()!;
    setObjectDisplayMode(id, "embedded");
    expect(getSceneObject(id)!.displayMode).toBe("embedded");
    setObjectRepresentation(id, "points");
    expect(getSceneObject(id)!.representation).toBe("surface");
    expect(canApplySurfaceValues(id)).toBe(false);
    // 線の上を通る視線でも、表面としては当たらない。
    expect(pickSurfacePoint({ origin: [1, 0, -10], dir: [0, 0, 1] })).toBeNull();
    removeObject(id);
    expect(getSceneObjects()).toHaveLength(0);
  });
});

describe("ストアからの取り込み", () => {
  it("自分のシリーズの新しいものだけ足す・初めての key だけ表示の切替を返す", () => {
    putPluginLines(entry());
    putPluginLines(entry({ key: "x", seriesUid: "S2" }));
    const applied = new Map<string, number>();
    expect(applyPluginLines("S1", applied)).toEqual({ added: 1, firstView: "ortho" });
    expect(getSceneObjects()).toHaveLength(1);
    // 何も変わっていなければ足さない。
    expect(applyPluginLines("S1", applied)).toEqual({ added: 0, firstView: null });
    // 同じ key の置き換え: 足すが、表示は切り替えない（利用者が選んだ表示を変えない）。
    putPluginLines(entry({ view: "objects", points: new Float32Array([0, 0, 0, 0, 3, 0]), offsets: new Uint32Array([0, 2]), colors: new Uint8Array(6) }));
    expect(applyPluginLines("S1", applied)).toEqual({ added: 1, firstView: null });
    expect(getSceneObjects()).toHaveLength(1);
    expect(getSceneObjects()[0].pluginLines!.lineCount).toBe(1);
    // 別の key を初めて足すと、その線の求める表示を返す。
    putPluginLines(entry({ key: "second", view: "objects" }));
    expect(applyPluginLines("S1", applied)).toEqual({ added: 1, firstView: "objects" });
    expect(getSceneObjects()).toHaveLength(2);
  });
});
