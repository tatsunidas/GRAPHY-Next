/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 「ROI 内のみ」の集計。値は 8x + 40z（手計算できる合成）で、10×10 の矩形は階級が 1 つおきに 10 画素ずつになる。
import { describe, expect, it } from "vitest";
import { minMaxOf } from "./lutContext";
import { collectLutRoiHistogram, pickLutRoiMembers, shapeInsideIndices, type LutRoiMember } from "./lutRoiHistogramCore";
import { computeRoiStatsFrom } from "./roiStats";
import { solidSliceVoxels } from "./roi3dBox";

const W = 64;
const slice = (z: number) => ({ values: Float32Array.from({ length: W * W }, (_, i) => 8 * (i % W) + 40 * z), width: W, height: W });
const SLICES: Record<string, ReturnType<typeof slice>> = { a: slice(0), b: slice(1) };
const rect = (x0: number, y0: number, x1: number, y1: number): [number, number][] => [[x0, y0], [x1, y0], [x0, y1], [x1, y1]];

function shape(key: string, x0: number, on: string[] = ["a"], extra: Partial<LutRoiMember> = {}): LutRoiMember {
  return {
    key,
    kind: "shape",
    hidden: false,
    slices: () => on,
    indices: async (id) => shapeInsideIndices({ tool: "RectangleROI", pointsPx: rect(x0, 20, x0 + 10, 30) }, SLICES[id]),
    ...extra,
  };
}

const range = () => {
  const mm = minMaxOf([...SLICES.a.values, ...SLICES.b.values])!;
  return { lo: 0, hi: mm.max };
};

const run = (members: LutRoiMember[], target: "selected" | "group" = "selected", onlyImageId: string | null = "a") =>
  collectLutRoiHistogram({ target, members, onlyImageId, ...range(), readSlice: async (id) => SLICES[id] ?? null });

const pixelsOf = async (p: ReturnType<typeof run>) => {
  const r = await p;
  if (!r?.ok) throw new Error(`not ok: ${r && !r.ok ? r.reason : "stale"}`);
  return r.pixels;
};

describe("形の ROI の画素", () => {
  it.each([
    ["RectangleROI", rect(10.2, 20.3, 20.7, 31.1)],
    ["EllipticalROI", [[20, 30], [20, 10], [12, 20], [28, 20]] as [number, number][]],
    ["CircleROI", [[30, 30], [37.3, 30]] as [number, number][]],
    ["CircleROI", [[30.2, 30.2], [30.3, 30.2]] as [number, number][]],
  ])("%s の画素数は ROI 統計と一致する", (tool, pointsPx) => {
    const stats = computeRoiStatsFrom({ roiUid: "r", tool, imageId: "a", pointsPx, slice: { ...SLICES.a, unit: "" } as never, unit: "", spacingX: 1, spacingY: 1 });
    expect(stats.geometry.sampleCount).toBeGreaterThan(0);
    expect(shapeInsideIndices({ tool, pointsPx }, SLICES.a)!.length).toBe(stats.geometry.sampleCount);
  });

  it("開いた輪郭・線・点は面が無い", () => {
    expect(shapeInsideIndices({ tool: "PlanarFreehandROI", pointsPx: rect(1, 1, 5, 5), closed: false }, SLICES.a)).toBeNull();
    expect(shapeInsideIndices({ tool: "Length", pointsPx: [[1, 1], [5, 5]] }, SLICES.a)).toBeNull();
    expect(shapeInsideIndices({ tool: "Probe", pointsPx: [[1, 1]] }, SLICES.a)).toBeNull();
  });
});

describe("集計", () => {
  it("10×10 の矩形は、値の階級が 10 個で各 10 画素", async () => {
    const r = await run([shape("r", 10)]);
    expect(r?.ok).toBe(true);
    if (!r?.ok) return;
    expect(r.pixels).toBe(100);
    expect(r.counts.filter((n) => n > 0)).toEqual(Array(10).fill(10));
    expect(r.outOfRange).toBe(0);
  });

  it("半分重なる 2 矩形は 150（重なりは 1 回だけ）", async () => {
    expect(await pixelsOf(run([shape("r1", 10), shape("r2", 15)]))).toBe(150);
  });

  it("範囲が「シリーズ全体」なら全スライス、「スライス」なら表示中の 1 枚", async () => {
    expect(await pixelsOf(run([shape("r", 10, ["a", "b"])]))).toBe(100);
    expect(await pixelsOf(run([shape("r", 10, ["a", "b"])], "selected", null))).toBe(200);
    expect(await run([shape("r", 10, ["b"])])).toMatchObject({ ok: false, reason: "notOnSlice" });
  });

  it("面の無い ROI は除いて件数を出し、別シリーズは数えない", async () => {
    const flat = shape("f", 10, ["a"], { flat: true });
    const other = shape("o", 30, ["a"], { elsewhere: true });
    expect(await run([shape("r", 10), flat, other])).toMatchObject({ ok: true, pixels: 100, excluded: 1 });
    expect(await run([flat])).toMatchObject({ ok: false, reason: "noArea", excluded: 1 });
    expect(await run([other])).toMatchObject({ ok: false, reason: "otherSeries" });
  });

  it("対象が無い・読めない", async () => {
    expect(await run([])).toMatchObject({ ok: false, reason: "noSelection" });
    expect(await run([], "group")).toMatchObject({ ok: false, reason: "noGroup" });
    expect(await run([shape("r", 10, ["a"], { slices: () => null })])).toMatchObject({ ok: false, reason: "unreadable" });
    expect(await run([shape("r", 10), shape("u", 30, ["a"], { indices: async () => null })])).toMatchObject({ ok: false, reason: "unreadable" });
  });

  it("範囲の外の画素は数を分けて出す", async () => {
    const r = await collectLutRoiHistogram({ target: "selected", members: [shape("r", 10)], onlyImageId: "a", lo: 0, hi: 119, readSlice: async () => SLICES.a });
    expect(r).toMatchObject({ ok: true, pixels: 100, outOfRange: 50 });
  });

  it("球は内側の画素だけ、面が届かないスライスは 0", async () => {
    const plane = (z: number) => ({ imagePositionPatient: [0, 0, z], rowCosines: [1, 0, 0], columnCosines: [0, 1, 0], rowPixelSpacing: 1, columnPixelSpacing: 1 }) as never;
    const ball = { shape: "ellipsoid" as const, center: [32, 32, 0] as [number, number, number], size: [10, 10, 10] as [number, number, number] };
    const solid: LutRoiMember = { key: "s", kind: "solid", hidden: false, slices: () => ["a", "b"], indices: async (id) => solidSliceVoxels(ball, plane(id === "a" ? 0 : 100), W, W) };
    let inside = 0;
    for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) if (Math.hypot(x - 32, y - 32) <= 5) inside++;
    expect(await pixelsOf(run([solid], "selected", null))).toBe(inside);
    expect(await run([solid], "selected", "b")).toMatchObject({ ok: false, reason: "notOnSlice" });
  });

  it("古くなった計算は打ち切る", async () => {
    expect(await collectLutRoiHistogram({ target: "selected", members: [shape("r", 10)], onlyImageId: "a", ...range(), readSlice: async () => SLICES.a, isStale: () => true })).toBeNull();
  });
});

describe("対象の選び分け", () => {
  const all = [
    shape("s1", 10, ["a"], { groupId: "g" }),
    shape("s2", 30, ["a"], { groupId: "g", hidden: true }),
    shape("s3", 40),
    shape("ball", 50, ["a"], { kind: "solid", groupId: "g" }),
  ];
  it("選択中は非表示も数え、グループは非表示を除く。球・箱はグループでは対象外", async () => {
    expect(pickLutRoiMembers(all, "selected", new Set(["s2", "s3"]), null).map((m) => m.key)).toEqual(["s2", "s3"]);
    const g = pickLutRoiMembers(all, "group", new Set(), "g");
    expect(g.map((m) => m.key)).toEqual(["s1", "ball"]);
    expect(await run(g, "group")).toMatchObject({ ok: true, pixels: 100, excluded: 1 });
    expect(pickLutRoiMembers(all, "group", new Set(), null)).toEqual([]);
  });
});
