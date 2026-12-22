import { describe, expect, it } from "vitest";
import { makeActorTransform, makeCameraProjector, makeLassoTest, makeVoxelScreenMap, pointInPolygon, type CutMode } from "./volumeCut";
import { fillRuns, restoreRuns, runsExtent, runsVoxels, VolumeSculpt, type Runs } from "./volumeSculpt";
import { voxelToWorld, type VolumeGeom } from "../viewer/labelVolume";

type Poly = [number, number][];

function rng(seed: number) {
  return () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
}

const GEOM: VolumeGeom = { dims: [20, 18, 16], spacing: [0.7, 0.8, 2.5], origin: [-7, -7, -20], direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
// 斜めから見る透視カメラ（行優先で返す vtk の形）。
const rowMajor = {
  view: [0.8, 0, 0.6, 1, 0, 1, 0, -2, -0.6, 0, 0.8, -120, 0, 0, 0, 1],
  proj: [1.5, 0, 0, 0, 0, 2, 0, 0, 0, 0, -1.02, -2, 0, 0, -1, 0],
};
const renderer = { getActiveCamera: () => ({ getViewMatrix: () => rowMajor.view, getProjectionMatrix: () => rowMajor.proj }) };
const actor = {
  getMatrix: () => [0, -1, 0, 3, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
  getIsIdentity: () => false,
};

describe("makeLassoTest", () => {
  it("ランダムな多角形で pointInPolygon と同じ（自己交差・輪郭の近くを含む）", () => {
    const r = rng(7);
    let inside = 0, flippedDiff = 0;
    for (let t = 0; t < 40; t++) {
      const poly: Poly = Array.from({ length: 3 + Math.floor(r() * 12) }, () => [r() * 120 - 10, r() * 90 - 10]);
      const test = makeLassoTest(poly);
      for (let n = 0; n < 3000; n++) {
        // 半分は輪郭の頂点の近く。
        const p: [number, number] = n % 2 ? [r() * 140 - 20, r() * 110 - 20] : [poly[n % poly.length][0] + r() * 2 - 1, poly[n % poly.length][1] + r() * 2 - 1];
        const want = pointInPolygon(p, poly);
        expect(test(p[0], p[1])).toBe(want);
        if (want) inside++;
        if (test(p[0], p[1]) !== !want) flippedDiff++;
      }
    }
    expect(inside).toBeGreaterThan(1000);
    expect(flippedDiff).toBeGreaterThan(0);
  });
});

describe("makeVoxelScreenMap", () => {
  it("actor・カメラ・ボクセルの座標を 1 つずつ掛けた結果と一致する", () => {
    const map = makeVoxelScreenMap(renderer, 640, 480, actor, GEOM)!;
    const project = makeCameraProjector(renderer, 640, 480)!;
    const xf = makeActorTransform(actor);
    for (const [i, j, k] of [[0, 0, 0], [19, 17, 15], [3, 11, 7]]) {
      const want = project(xf(voxelToWorld(GEOM, i, j, k)))!;
      const dot = (v: number[]) => v[0] * i + v[1] * j + v[2] * k + v[3];
      expect(dot(map.x) / dot(map.w)).toBeCloseTo(want[0], 6);
      expect(dot(map.y) / dot(map.w)).toBeCloseTo(want[1], 6);
    }
  });
});

function drain(gen: Generator<number, Runs>): { runs: Runs; steps: number } {
  let steps = 0;
  for (let r = gen.next(); ; r = gen.next()) {
    if (r.done) return { runs: r.value, steps };
    steps++;
  }
}

describe("VolumeSculpt", () => {
  const map = makeVoxelScreenMap(renderer, 640, 480, null, GEOM)!;
  const project = makeCameraProjector(renderer, 640, 480)!;
  const screen: [number, number][] = [];
  for (const i of [0, 19]) for (const j of [0, 17]) for (const k of [0, 15]) screen.push(project(voxelToWorld(GEOM, i, j, k))!);
  const mid = (a: number) => (Math.min(...screen.map((p) => p[a])) + Math.max(...screen.map((p) => p[a]))) / 2;
  const poly: Poly = [[mid(0) - 30, mid(1) - 30], [mid(0) + 25, mid(1) - 10], [mid(0), mid(1) + 35]];
  const [nx, ny, nz] = GEOM.dims;
  const brute = (mode: CutMode) => {
    const out: boolean[] = [];
    for (let k = 0; k < nz; k++)
      for (let j = 0; j < ny; j++)
        for (let i = 0; i < nx; i++) out.push(pointInPolygon(project(voxelToWorld(GEOM, i, j, k))!, poly) === (mode === "inside"));
    return out;
  };

  it.each(["inside", "outside"] as const)("%s: 総当たりと同じボクセルを切る", (mode) => {
    const s = new VolumeSculpt(GEOM.dims);
    const { runs, steps } = drain(s.plan(map, makeLassoTest(poly), mode, 4));
    expect(steps).toBe(3);
    s.mark(runs, true);
    const want = brute(mode);
    const n = want.filter(Boolean).length;
    expect(n).toBeGreaterThan(0);
    expect(n).toBeLessThan(want.length);
    expect(want.map((_, i) => s.isRemoved(i))).toEqual(want);
    expect([s.removedCount, runsVoxels(runs), runsVoxels(s.removedRuns())]).toEqual([n, n, n]);
  });

  it("2 回目は新しく切る分だけ。戻すと配列も状態も元どおり", () => {
    const s = new VolumeSculpt(GEOM.dims);
    const data = Int16Array.from({ length: nx * ny * nz }, (_, i) => (i % 500) - 100);
    const original = data.slice();
    const first = drain(s.plan(map, makeLassoTest(poly), "inside")).runs;
    s.mark(first, true);
    fillRuns(first, data, -100);
    expect(data).not.toEqual(original);
    expect(runsVoxels(drain(s.plan(map, makeLassoTest(poly), "inside")).runs)).toBe(0);
    const second = drain(s.plan(map, makeLassoTest(poly), "outside")).runs;
    expect(runsVoxels(second)).toBe(nx * ny * nz - runsVoxels(first));
    s.mark(second, true);
    fillRuns(second, data, -100);
    s.mark(second, false);
    restoreRuns(second, data, (i) => original[i]);
    expect(s.removedCount).toBe(runsVoxels(first));
    s.mark(first, false);
    restoreRuns(first, data, (i) => original[i]);
    expect(s.removedCount).toBe(0);
    expect(data).toEqual(original);
  });

  it("外接箱", () => {
    expect(runsExtent(new Int32Array(0), GEOM.dims)).toBeNull();
    expect(runsExtent(Int32Array.of(nx * ny * 2 + nx * 3 + 4, 5, nx * 7 + 1, 2), GEOM.dims)).toEqual([1, 8, 3, 7, 0, 2]);
  });

  describe("planMask", () => {
    const total = nx * ny * nz;
    const mask = Uint8Array.from({ length: total }, (_, i) => (i % 7 === 0 || i % 11 === 0 ? 1 : 0));
    const want = (mode: CutMode) => Array.from(mask, (m) => (m !== 0) === (mode === "inside"));

    it.each(["inside", "outside"] as const)("%s: 総当たりと同じボクセルを切る", (mode) => {
      const s = new VolumeSculpt(GEOM.dims);
      const { runs, steps } = drain(s.planMask(mask, mode, 4));
      expect(steps).toBe(3);
      s.mark(runs, true);
      const w = want(mode);
      expect(w.some(Boolean) && !w.every(Boolean)).toBe(true);
      expect(w.map((_, i) => s.isRemoved(i))).toEqual(w);
      expect(runsVoxels(runs)).toBe(w.filter(Boolean).length);
    });

    it("既に切った所は数えない", () => {
      const s = new VolumeSculpt(GEOM.dims);
      const first = drain(s.planMask(mask, "inside")).runs;
      s.mark(first, true);
      expect(runsVoxels(drain(s.planMask(mask, "inside")).runs)).toBe(0);
      expect(runsVoxels(drain(s.planMask(mask, "outside")).runs)).toBe(total - runsVoxels(first));
    });
  });
});
