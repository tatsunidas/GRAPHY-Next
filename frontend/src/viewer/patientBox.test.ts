/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";
import type { VolumeGeom } from "./labelVolume";
import { voxelToWorld } from "./labelVolume";
import { axisToleranceRad, boxFromContinuousPlanes, boxFromGeom, boxToContinuousPlanes, boxToExtent, boxVolumeMm3, validateBox, type PatientBox, type Vec, extentToTexClip,
  boxFromVolume, boxGrid, polygonCentroid3d } from "./patientBox";

// z 軸まわりに 30° 傾いた格子
const s = Math.sin(Math.PI / 6), c = Math.cos(Math.PI / 6);
const geom: VolumeGeom = { dims: [40, 30, 20], spacing: [0.5, 0.8, 2], origin: [10, -5, 7], direction: [c, -s, 0, s, c, 0, 0, 0, 1] };
const full = boxFromGeom(geom, "for");

/** 箱の中にボクセル中心がある番号を総当たりで数えた範囲。 */
function bruteExtent(box: PatientBox) {
  const out = [Infinity, -Infinity, Infinity, -Infinity, Infinity, -Infinity];
  for (let i = 0; i < geom.dims[0]; i++)
    for (let j = 0; j < geom.dims[1]; j++)
      for (let k = 0; k < geom.dims[2]; k++) {
        const p = voxelToWorld(geom, i, j, k);
        const inside = box.axes.every((u, a) => {
          const d = u[0] * (p[0] - box.center[0]) + u[1] * (p[1] - box.center[1]) + u[2] * (p[2] - box.center[2]);
          return d > -box.size[a] / 2 + 1e-9 && d <= box.size[a] / 2 + 1e-9;
        });
        if (inside) [i, j, k].forEach((v, a) => { out[2 * a] = Math.min(out[2 * a], v); out[2 * a + 1] = Math.max(out[2 * a + 1], v); });
      }
  return out;
}

describe("extentToTexClip", () => {
  it("端の面は 0・1、内側の面はボクセル中心", () => {
    expect(extentToTexClip([0, 9, 2, 5, 0, 3], [10, 10, 4])).toEqual({ min: [0, 0.25, 0], max: [1, 0.55, 1] });
  });
});

describe("patientBox", () => {
  it("全体の箱はすべてのボクセルを含み、端で止めた印は付かない", () => {
    expect(boxToExtent(full, geom)).toEqual({ ok: true, extent: [0, 39, 0, 29, 0, 19], clamped: Array(6).fill(false) });
    expect(boxVolumeMm3(full)).toBeCloseTo(20 * 24 * 40, 9);
  });

  it("中心が内側のボクセルだけ（総当たりと一致。面上の中心は上の面だけ含む）", () => {
    for (const [center, size] of [[[5, 6, 4], [3, 4, 8]], [[10, 10, 8], [2.4, 3.1, 7]], [[0, 0, 0], [6, 9, 3]]] as const) {
      const at = voxelToWorld(geom, center[0], center[1], center[2]) as Vec;
      const box = { ...full, center: at, size: [...size] as Vec };
      const r = boxToExtent(box, geom);
      expect(r.ok && r.extent).toEqual(bruteExtent(box));
    }
  });

  it("軸の順と符号を変えた同じ箱は同じ範囲、大きさを入れ替えないと変わる", () => {
    const box = { ...full, size: [3, 8, 6] as Vec };
    const [u, v, w] = box.axes;
    const neg = v.map((x) => -x) as Vec;
    expect(boxToExtent({ ...box, size: [8, 3, 6], axes: [neg, u, w] }, geom)).toEqual(boxToExtent(box, geom));
    expect(boxToExtent({ ...box, axes: [v, u, w] }, geom)).not.toEqual(boxToExtent(box, geom));
  });

  it("外まで出た箱は端で止めて印を付け、箱そのものは変えない", () => {
    const box = { ...full, size: [100, 8, 6] as Vec };
    const r = boxToExtent(box, geom);
    expect(r.ok && [r.extent[0], r.extent[1], ...r.clamped.slice(0, 4)]).toEqual([0, 39, true, true, false, false]);
    expect(box.size[0]).toBe(100);
  });

  it("連続の添字との往復は丸めない", () => {
    const box = { ...full, center: [12.3, 1.7, 20.05] as Vec, size: [4.44, 5.55, 6.66] as Vec };
    const back = boxFromContinuousPlanes(boxToContinuousPlanes(box, geom)!, geom, "for");
    back.center.forEach((v, a) => expect(v).toBeCloseTo(box.center[a], 9));
    back.size.forEach((v, a) => expect(v).toBeCloseTo(box.size[a], 9));
  });

  it("向きの違う箱・不正な箱・空の箱は範囲を出さない", () => {
    const rotated = (rad: number): PatientBox["axes"] => {
      const t = Math.PI / 6 + rad;
      return [[Math.cos(t), Math.sin(t), 0], [-Math.sin(t), Math.cos(t), 0], [0, 0, 1]];
    };
    const tol = axisToleranceRad(geom);
    expect(boxToExtent({ ...full, axes: rotated(tol * 0.9) }, geom).ok).toBe(true);
    expect(boxToExtent({ ...full, axes: rotated(tol * 1.1) }, geom)).toEqual({ ok: false, reason: "axes" });
    for (const size of [[0, 1, 1], [-1, 1, 1], [NaN, 1, 1]] as Vec[]) {
      expect(validateBox({ ...full, size })).toBe(false);
      expect(boxToExtent({ ...full, size }, geom)).toEqual({ ok: false, reason: "invalid" });
    }
    expect(boxToExtent({ ...full, center: [500, 500, 500] }, geom)).toEqual({ ok: false, reason: "empty" });
  });
});

describe("boxGrid", () => {
  const src = {
    dims: [40, 30, 20] as [number, number, number],
    spacing: [0.5, 0.5, 2] as [number, number, number],
    indexToWorld: Float64Array.from([0.5, 0, 0, 10, 0, 0.5, 0, -5, 0, 0, 2, 7, 0, 0, 0, 1]),
    worldToIndex: Float64Array.from([2, 0, 0, -20, 0, 2, 0, 10, 0, 0, 0.5, -3.5, 0, 0, 0, 1]),
  };
  const box: PatientBox = { center: [20.13, 2.2, 27.4], size: [24, 6, 8], axes: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], frameOfReferenceUid: null };

  it("大きさは出力の外形。点の重心は箱の中心", () => {
    const g = boxGrid(box, [0.1, 0.1, 0.1])!;
    expect(g.dims).toEqual([240, 60, 80]);
    expect(g.indexToWorld[3] + (239 * 0.1) / 2).toBeCloseTo(20.13, 9);
    expect(boxGrid(box, [0.7, 0.5, 2])!.dims).toEqual([34, 12, 4]);
    expect(boxGrid({ ...box, size: [0.05, 6, 8] }, [0.1, 0.1, 0.1])).toBeNull();
  });

  it("間隔と軸が元と同じなら、先頭は元のボクセル中心に載る", () => {
    const g = boxGrid(box, [0.5, 0.5, 2], src)!;
    expect(g.snapped).toBe(true);
    for (let a = 0; a < 3; a++) {
      const i = src.worldToIndex[5 * a] * g.indexToWorld[4 * a + 3] + src.worldToIndex[4 * a + 3];
      expect(Math.abs(i - Math.round(i))).toBeLessThan(1e-9);
    }
    expect(boxGrid(box, [0.4, 0.5, 2], src)!.snapped).toBe(false);
  });

  it("全体の箱は、元と同じ格子になる", () => {
    const g = boxGrid(boxFromVolume(src, null), [0.5, 0.5, 2], src)!;
    expect(g.dims).toEqual(src.dims);
    expect([g.indexToWorld[3], g.indexToWorld[7], g.indexToWorld[11]]).toEqual([10, -5, 7]);
  });
});

describe("polygonCentroid3d", () => {
  it("頂点が偏っていても面積の重心", () => {
    const c = polygonCentroid3d([[0, 0, 5], [1, 0, 5], [2, 0, 5], [3, 0, 5], [4, 0, 5], [4, 2, 5], [0, 2, 5]]);
    expect(c[0]).toBeCloseTo(2, 9);
    expect(c[1]).toBeCloseTo(1, 9);
    expect(c[2]).toBeCloseTo(5, 9);
  });
});

describe("3D の箱と切り出しの点数", () => {
  it("全体の箱を元の間隔で切り出すと、点数は元と同じ", () => {
    const n = geom.dims;
    expect(boxGrid(boxFromGeom(geom, "for"), [...geom.spacing] as Vec)!.dims).toEqual([...n]);
  });
  it("描画する範囲の点数は、同じ間隔で切り出す点数と同じ（中心がボクセル中心でも間でも）", () => {
    const full = boxFromGeom(geom, "for");
    for (const at of [voxelToWorld(geom, 10, 8, 6), voxelToWorld(geom, 10.5, 8.5, 6.5)] as Vec[]) {
      for (const counts of [[2, 2, 2], [3, 5, 7], [4, 6, 8]]) {
        const box = { ...full, center: at, size: counts.map((c, a) => c * geom.spacing[a]) as Vec };
        const r = boxToExtent(box, geom);
        if (!r.ok) throw new Error(r.reason);
        expect([0, 1, 2].map((a) => r.extent[2 * a + 1] - r.extent[2 * a] + 1)).toEqual(counts);
      }
    }
  });
});
