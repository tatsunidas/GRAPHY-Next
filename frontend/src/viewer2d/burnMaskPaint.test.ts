/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";
import { polygonsFor, polygonsForSources } from "./burnMaskPaint";

const poly = (sops: string[], frames: number[] = []) => ({ xs: [0, 1, 1], ys: [0, 0, 1], sopInstanceUids: sops, frames });

describe("polygonsFor", () => {
  it("SOP とフレームで絞る。旧形式の矩形は全画像に当たる", () => {
    const mask = { seriesUid: "s", frames: [], rects: [{ x: 1, y: 2, w: 3, h: 4 }], polygons: [poly(["a"]), poly(["b"]), poly(["a"], [3])] };
    const hit = polygonsFor(mask, "a", 0)!;
    expect(hit.length).toBe(2);
    expect(hit[0].xs).toEqual([1, 4, 4, 1]);
    expect(polygonsFor(mask, "a", 3)!.length).toBe(3);
  });
  it("シリーズ既定のフレーム。画像を特定できなければ null（塗れたと扱わない）。指定が無ければ空", () => {
    const mask = { seriesUid: "s", frames: [1], rects: [], polygons: [poly([])] };
    expect(polygonsFor(mask, "a", 0)).toEqual([]);
    expect(polygonsFor(mask, "a", 1)!.length).toBe(1);
    expect(polygonsFor(mask, null, 1)).toBeNull();
    expect(polygonsFor({ seriesUid: "s", frames: [], rects: [] }, null, 0)).toEqual([]);
  });
});

describe("polygonsForSources", () => {
  const src = (sop: string | null) => ({ sop, metadataSop: sop, frame: 0, tile: false });
  const mask = { seriesUid: "s", frames: [], rects: [], polygons: [poly(["b"])] };
  it("厚みスライスは使う全スライスのぶんを合わせる。外のスライスの範囲は含めない", () => {
    expect(polygonsForSources(mask, "slab", [src("a"), src("b"), src("c")])!.length).toBe(1);
    expect(polygonsForSources(mask, "slab", [src("c"), src("d")])).toEqual([]);
    const all = { seriesUid: "s", frames: [], rects: [{ x: 0, y: 0, w: 2, h: 2 }] };
    expect(polygonsForSources(all, "slab", [src("a"), src("b")])!.length).toBe(1);
  });
  it("1 枚でも判定できなければ null", () => {
    expect(polygonsForSources(mask, "slab", [src("b"), src(null)])).toBeNull();
    expect(polygonsForSources(mask, "slab", [src("b"), { ...src("a"), tile: true }])).toBeNull();
  });
  it("断面と、元の画像が引けない表示は、範囲があれば null。無ければ空", () => {
    expect(polygonsForSources(mask, "reformat", [src("b")])).toBeNull();
    expect(polygonsForSources(mask, "file", [])).toBeNull();
    expect(polygonsForSources({ seriesUid: "s", frames: [], rects: [] }, "reformat", [src("b")])).toEqual([]);
  });
});
