/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// host.showLines の検証: 正例（向きの色・点ごとの色）と、理由ごとの負例。
import { afterEach, describe, expect, it } from "vitest";
import { directionColors, MAX_LINE_POINTS, MAX_LINES, showLinesFromPlugin, validateLinesSpec, type PluginLinesSpec } from "./pluginLinesApi";
import { closePluginLinesChannel, listPluginLines } from "../viewer3d/pluginLinesStore";

// 2 本: x 方向に 3 点、z 方向に 2 点。
const base = (over: Partial<PluginLinesSpec> = {}): PluginLinesSpec => ({
  source: { seriesUid: "S1" },
  key: "k1",
  label: "線維束",
  lines: { points: [0, 0, 0, 1, 0, 0, 2, 0, 0, 5, 5, 5, 5, 5, 9], offsets: [0, 3, 5] },
  colors: "direction",
  ...over,
});
const bad = (spec: PluginLinesSpec, re: RegExp) => {
  const v = validateLinesSpec(spec);
  expect(v.ok).toBe(false);
  if (!v.ok) expect(v.error).toMatch(re);
};

afterEach(() => closePluginLinesChannel());

describe("validateLinesSpec", () => {
  it("正例: 型付き配列へ写し、向きの色を付ける（x＝赤、z＝青）・既定の表示は ortho", () => {
    const v = validateLinesSpec(base());
    expect(v.ok).toBe(true);
    if (!v.ok) return;
    expect(v.points).toBeInstanceOf(Float32Array);
    expect(Array.from(v.offsets)).toEqual([0, 3, 5]);
    expect(Array.from(v.colors)).toEqual([255, 0, 0, 255, 0, 0, 255, 0, 0, 0, 0, 255, 0, 0, 255]);
    expect(v.colorSource).toBe("direction");
    expect(v.view).toBe("ortho");
  });
  it("向きの色は線をどちらからたどっても同じ・斜めは成分の比・線の境をまたがない", () => {
    const fwd = directionColors(new Float32Array([0, 0, 0, 3, 4, 0, 6, 8, 0]), new Uint32Array([0, 3]));
    const rev = directionColors(new Float32Array([6, 8, 0, 3, 4, 0, 0, 0, 0]), new Uint32Array([0, 3]));
    expect(Array.from(fwd)).toEqual(Array.from(rev));
    expect(Array.from(fwd.slice(0, 3))).toEqual([153, 204, 0]);
    // 1 本目の末尾（y 方向）は、2 本目の先頭（x 方向）の影響を受けない。
    const two = directionColors(new Float32Array([0, 0, 0, 0, 1, 0, 9, 9, 9, 10, 9, 9]), new Uint32Array([0, 2, 4]));
    expect(Array.from(two)).toEqual([0, 255, 0, 0, 255, 0, 255, 0, 0, 255, 0, 0]);
  });
  it("正例: 点ごとの色はそのまま・view を選べる", () => {
    const colors = Array.from({ length: 15 }, (_, i) => i * 10);
    const v = validateLinesSpec(base({ colors, view: "objects" }));
    expect(v.ok).toBe(true);
    if (!v.ok) return;
    expect(Array.from(v.colors)).toEqual(colors);
    expect(v.colorSource).toBe("plugin");
    expect(v.view).toBe("objects");
  });
  it("負例: 形・値・上限", () => {
    bad(base({ key: "" }), /key/);
    bad(base({ label: "  " }), /label/);
    bad(base({ view: "vr" as never }), /view/);
    bad(base({ lines: { points: [0, 0, 0, 1], offsets: [0, 1] } }), /3 の倍数/);
    bad(base({ lines: { points: [], offsets: [0, 0] } }), /空でない/);
    bad(base({ lines: { points: [0, 0, 0, 1, 0, 0], offsets: [0] } }), /本数 \+ 1/);
    bad(base({ lines: { points: [0, 0, 0, 1, 0, 0], offsets: [1, 2] } }), /先頭は 0/);
    bad(base({ lines: { points: [0, 0, 0, 1, 0, 0, 2, 0, 0], offsets: [0, 2] } }), /末尾/);
    bad(base({ lines: { points: [0, 0, 0, 1, 0, 0, 2, 0, 0], offsets: [0, 1, 3] } }), /2 点未満/);
    bad(base({ lines: { points: [0, 0, 0, 1, 0, 0, 2, 0, 0], offsets: [0, 3, 3] } }), /2 点未満/);
    bad(base({ lines: { points: [0, 0, 0, 1, 0, 0], offsets: [0, 1.5, 2] } }), /整数/);
    bad(base({ lines: { points: [0, 0, 0, 1, 0, 0], offsets: [0, 9] } }), /範囲/);
    bad(base({ lines: { points: [0, 0, 0, NaN, 0, 0], offsets: [0, 2] } }), /有限/);
    bad(base({ lines: { points: [0, 0, 0, Infinity, 0, 0], offsets: [0, 2] } }), /有限/);
    bad(base({ colors: [1, 2, 3] }), /colors の数/);
    bad(base({ colors: Array.from({ length: 15 }, () => 256) }), /0〜255/);
    bad(base({ colors: Array.from({ length: 15 }, () => 0.5) }), /0〜255/);
    bad(base({ colors: "fa" as never }), /colors/);
    bad(base({ lines: { points: new Float32Array((MAX_LINE_POINTS + 1) * 3), offsets: [0, MAX_LINE_POINTS + 1] } }), /点が多すぎ/);
    bad(base({ lines: { points: new Float32Array(6), offsets: new Uint32Array(MAX_LINES + 2) } }), /線が多すぎ/);
  });
  it("呼び出し元の配列を参照しない（あとで書き換えられても変わらない）", () => {
    const pts = new Float32Array([0, 0, 0, 1, 0, 0]);
    const v = validateLinesSpec(base({ lines: { points: pts, offsets: [0, 2] } }));
    pts[3] = 99;
    expect(v.ok && v.points[3]).toBe(1);
  });
});

describe("showLinesFromPlugin", () => {
  const ok = async () => ({ ok: true });
  it("出自は host が入れる・本数と点数を返す・同じ key は置き換え", async () => {
    const r = await showLinesFromPlugin(base(), { id: "p1", name: "追跡", version: "1.2.0" }, ok);
    expect(r).toEqual({ ok: true, objectKey: "k1", lineCount: 2, pointCount: 5 });
    await showLinesFromPlugin(base({ lines: { points: [0, 0, 0, 0, 1, 0], offsets: [0, 2] } }), { id: "p1", name: "追跡", version: "1.2.0" }, ok);
    const l = listPluginLines();
    expect(l).toHaveLength(1);
    expect(l[0].producer).toEqual({ id: "p1", name: "追跡", version: "1.2.0" });
    expect(l[0].offsets.length).toBe(2);
    expect(l[0].view).toBe("ortho");
  });
  it("負例: 3D 窓を開けない（シリーズが無い等）なら、ストアに何も入らない", async () => {
    const r = await showLinesFromPlugin(base(), { id: "p", name: "n", version: "1" }, async () => ({ ok: false, error: "指定のシリーズは開いているタイルにありません" }));
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/タイル/);
    expect(listPluginLines()).toHaveLength(0);
  });
  it("負例: 検証に落ちたら 3D 窓も開かない", async () => {
    let opened = 0;
    const r = await showLinesFromPlugin(base({ colors: [1] }), { id: "p", name: "n", version: "1" }, async () => (opened++, { ok: true }));
    expect(r.ok).toBe(false);
    expect(opened).toBe(0);
  });
});
