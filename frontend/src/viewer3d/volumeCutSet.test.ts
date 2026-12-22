import { describe, expect, it } from "vitest";
import { voxelToWorld, type VolumeGeom } from "../viewer/labelVolume";
import type { ScreenMap } from "./volumeCut";
import { buildCutSet, opsFor, parseCutSet, sameGeom, toLpsMap, toVoxelMap, volumeCenter, type LassoOp } from "./volumeCutSet";

// 斜め（z まわりに 30°）で、軸ごとに間隔が違う。
const [c, s] = [Math.cos(Math.PI / 6), Math.sin(Math.PI / 6)];
const GEOM: VolumeGeom = { dims: [11, 21, 5], spacing: [0.5, 2, 3], origin: [10, -20, 30], direction: [c, -s, 0, s, c, 0, 0, 0, 1] };
const MAP: ScreenMap = { x: [2, 1, 0, 7], y: [0, 3, 1, -4], w: [0, 0, 0.01, 1] };
const at = (r: number[], p: number[]) => r[0] * p[0] + r[1] * p[1] + r[2] * p[2] + r[3];
const OP: LassoOp = { mode: "inside", map: toLpsMap(MAP, GEOM), polygon: [[0, 0], [10, 0], [0, 10]] };

describe("volumeCutSet", () => {
  it("患者座標の行列は、同じボクセルを同じ画面の点へ写す", () => {
    for (const v of [[0, 0, 0], [10, 3, 4], [2, 20, 1]]) {
      const p = voxelToWorld(GEOM, v[0], v[1], v[2]);
      for (const k of ["x", "y", "w"] as const) expect(at(OP.map[k], p)).toBeCloseTo(at(MAP[k], v), 8);
    }
    const back = toVoxelMap(OP.map, GEOM);
    for (const k of ["x", "y", "w"] as const) back[k].forEach((n, i) => expect(n).toBeCloseTo(MAP[k][i], 8));
  });

  it("中心合わせは、ずれた同じ形のボリュームで同じボクセルになる。患者座標のままはずれる", () => {
    const moved: VolumeGeom = { ...GEOM, origin: [25, -20, 18] };
    const set = buildCutSet(GEOM, [OP]);
    const centered = toVoxelMap(opsFor(set, moved, "center")[0].map, moved);
    for (const k of ["x", "y", "w"] as const) centered[k].forEach((n, i) => expect(n).toBeCloseTo(MAP[k][i], 8));
    const kept = toVoxelMap(opsFor(set, moved, "patient")[0].map, moved);
    expect(Math.abs(kept.x[3] - MAP.x[3])).toBeGreaterThan(1);
    expect(sameGeom(GEOM, moved)).toBe(false);
    expect(sameGeom(GEOM, { ...GEOM })).toBe(true);
    expect(volumeCenter({ ...GEOM, direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] })).toEqual([12.5, 0, 36]);
  });

  it("書いて読み戻せる。壊れたもの・別の形式・点の少ないものは null", () => {
    const set = buildCutSet(GEOM, [OP]);
    expect(parseCutSet(JSON.stringify(set))).toEqual(set);
    expect(parseCutSet("{")).toBeNull();
    expect(parseCutSet("null")).toBeNull();
    expect(parseCutSet(JSON.stringify({ ...set, format: "x" }))).toBeNull();
    expect(parseCutSet(JSON.stringify({ ...set, version: 2 }))).toBeNull();
    expect(parseCutSet(JSON.stringify({ ...set, cuts: [] }))).toBeNull();
    expect(parseCutSet(JSON.stringify({ ...set, cuts: [{ ...OP, polygon: [[0, 0], [1, 1]] }] }))).toBeNull();
    expect(parseCutSet(JSON.stringify({ ...set, cuts: [{ ...OP, map: { ...OP.map, x: [1, 2, 3, null] } }] }))).toBeNull();
  });

  it("書き出すのは投げ縄だけ（ROI・骨の除去は含めず、かけた範囲も書かない）。kind の無い旧い記録も読める", () => {
    const runs = Int32Array.of(0, 4);
    const bone = { id: 1, seedMm: [0, 0, 0] as [number, number, number], T: 400, rMm: 1, filledMl: 0, protectedKept: 0, excludedRays: 0 };
    const set = buildCutSet(GEOM, [
      { kind: "mask", source: "roi", mode: "inside", runs },
      { ...OP, runs },
      { kind: "bone", runs, bone },
      { kind: "mask", source: "roi", mode: "outside", runs },
    ]);
    expect(set.cuts).toStrictEqual([OP]);
    expect(parseCutSet(JSON.stringify(set))).toEqual(set);
    expect(OP.kind).toBeUndefined();
    expect(parseCutSet(JSON.stringify({ ...set, cuts: [{ ...OP, kind: "lasso" }] }))).not.toBeNull();
    expect(parseCutSet(JSON.stringify({ ...set, cuts: [{ kind: "mask", source: "roi", mode: "inside" }] }))).toBeNull();
  });
});
