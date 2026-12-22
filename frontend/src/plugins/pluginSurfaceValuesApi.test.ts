/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { afterEach, describe, expect, it } from "vitest";
import { MAX_SURFACE_VERTICES, showSurfaceValuesFromPlugin, validateSurfaceValuesSpec } from "./pluginSurfaceValuesApi";
import type { PluginSurfaceValuesSpec } from "./pluginSurfaceValuesApi";
import { closePluginSurfaceChannel, listPluginSurfaces } from "../viewer3d/pluginSurfaceStore";

const base = (over: Partial<PluginSurfaceValuesSpec> = {}): PluginSurfaceValuesSpec => ({
  source: { seriesUid: "1.2.3" },
  key: "k1",
  label: "厚み",
  unit: "mm",
  mesh: { points: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1], triangles: [0, 1, 2, 0, 1, 3] },
  values: [1, 2, 3, 4],
  ...over,
});
const bad = (spec: PluginSurfaceValuesSpec, re: RegExp) => {
  const v = validateSurfaceValuesSpec(spec);
  expect(v.ok).toBe(false);
  if (!v.ok) expect(v.error).toMatch(re);
};

afterEach(() => closePluginSurfaceChannel());

describe("validateSurfaceValuesSpec", () => {
  it("正例: 配列も型付き配列も受け、内部は型付き配列に写す（呼び出し元の配列は参照しない）", () => {
    const pts = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1];
    const spec = base({ mesh: { points: pts, triangles: new Uint32Array([0, 1, 2]) }, values: new Float32Array([1, NaN, 3, 4]) });
    const v = validateSurfaceValuesSpec(spec);
    expect(v.ok).toBe(true);
    if (v.ok) {
      expect(v.points).toBeInstanceOf(Float32Array);
      expect(v.points).not.toBe(pts);
      expect(Array.from(v.values as Float32Array).map((x) => (Number.isNaN(x) ? "nan" : x))).toEqual([1, "nan", 3, 4]);
    }
  });
  it('"image" と範囲指定', () => {
    const v = validateSurfaceValuesSpec(base({ values: "image", range: [0, 10] }));
    expect(v.ok && v.values === "image" && v.range![1] === 10).toBe(true);
  });
  it("負例: 値の数が頂点数と違う（少ない・多い。多い方は他の検査に隠れず、数の検査だけが拒否する）", () => {
    bad(base({ values: [1, 2, 3] }), /一致しません/);
    bad(base({ values: [1, 2, 3, 4, 5] }), /一致しません/);
  });
  it("負例: 頂点番号が範囲外・小数・負", () => {
    bad(base({ mesh: { points: base().mesh.points, triangles: [0, 1, 4] } }), /範囲/);
    bad(base({ mesh: { points: base().mesh.points, triangles: [0, 1, 1.5] } }), /範囲/);
    bad(base({ mesh: { points: base().mesh.points, triangles: [0, 1, -1] } }), /範囲/);
  });
  it("負例: 点が非有限・3 の倍数でない・空", () => {
    bad(base({ mesh: { points: [0, 0, NaN, 1, 0, 0, 0, 1, 0, 0, 0, 1], triangles: [0, 1, 2] } }), /有限/);
    bad(base({ mesh: { points: [0, 0, 0, 1], triangles: [0, 1, 2] } }), /3 の倍数/);
    bad(base({ mesh: { points: [], triangles: [0, 1, 2] } }), /3 の倍数/);
    bad(base({ mesh: { points: base().mesh.points, triangles: [] } }), /3 つ組/);
  });
  it("負例: 値が無限大・数でない・有限値が 1 つも無い", () => {
    bad(base({ values: [1, Infinity, 3, 4] }), /無限大/);
    bad(base({ values: [1, null as unknown as number, 3, 4] }), /数ではありません/);
    bad(base({ values: [NaN, NaN, NaN, NaN] }), /有限の値が 1 つも/);
  });
  it("負例: 範囲が退化・自動の範囲が退化（全部同じ値）", () => {
    bad(base({ range: [5, 5] }), /range/);
    bad(base({ range: [9, 1] }), /range/);
    bad(base({ values: [2, 2, 2, 2] }), /すべて同じ/);
    expect(validateSurfaceValuesSpec(base({ values: [2, 2, 2, 2], range: [0, 4] })).ok).toBe(true);
  });
  it("負例: key・label が空、上限超え", () => {
    bad(base({ key: "" }), /key/);
    bad(base({ label: "  " }), /label/);
    const n = MAX_SURFACE_VERTICES + 1;
    bad(base({ mesh: { points: new Float32Array(n * 3), triangles: [0, 1, 2] }, values: "image" }), /頂点が多すぎ/);
  });
});

describe("showSurfaceValuesFromPlugin", () => {
  const ok = async () => ({ ok: true });
  it("出自は host が入れる（spec の何も使わない）・同じ key は置き換え", async () => {
    const r = await showSurfaceValuesFromPlugin(base(), { id: "p1", name: "厚みプラグイン", version: "1.2.0" }, ok);
    expect(r).toEqual({ ok: true, objectKey: "k1" });
    await showSurfaceValuesFromPlugin(base({ values: [9, 8, 7, 6] }), { id: "p1", name: "厚みプラグイン", version: "1.2.0" }, ok);
    const l = listPluginSurfaces();
    expect(l).toHaveLength(1);
    expect(l[0].producer).toEqual({ id: "p1", name: "厚みプラグイン", version: "1.2.0" });
    expect(Array.from(l[0].values as Float32Array)).toEqual([9, 8, 7, 6]);
  });
  it("負例: 3D 窓を開けない（シリーズが無い等）なら、ストアに何も入らない", async () => {
    const r = await showSurfaceValuesFromPlugin(base(), { id: "p", name: "n", version: "1" }, async () => ({ ok: false, error: "指定のシリーズは開いているタイルにありません" }));
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/タイル/);
    expect(listPluginSurfaces()).toHaveLength(0);
  });
  it("負例: 検証に落ちたら 3D 窓も開かない", async () => {
    let opened = 0;
    const r = await showSurfaceValuesFromPlugin(base({ values: [1] }), { id: "p", name: "n", version: "1" }, async () => (opened++, { ok: true }));
    expect(r.ok).toBe(false);
    expect(opened).toBe(0);
  });
});
