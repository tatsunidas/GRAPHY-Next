import { describe, expect, it, vi } from "vitest";

vi.mock("@cornerstonejs/core", () => ({ imageLoader: {}, metaData: { get: () => undefined }, utilities: {} }));

import { makeVolume } from "../viewer/regGeometry";
import { NonUniformSliceSpacingError } from "../viewer/regVolumeLoader";
import { compareRoiValues } from "../viewer/roiCompare";
import type { SeriesRoi } from "../viewer/roiSeriesTable";
import { measurePluginRoiTable } from "./pluginRoiTableApi";
import type { PluginSeriesRef, PluginVolume } from "./pluginTypes";

type Vec3 = [number, number, number];
const AXIAL = [1, 0, 0, 0, 1, 0];

/** 値が患者座標の関数であるシリーズ。格子が違っても真値は同じ。 */
function series(
  uid: string,
  value: (p: Vec3) => number,
  { dims = [41, 41, 41] as Vec3, spacing = [1, 1, 1] as Vec3, origin = [-20, -20, -20] as Vec3, iop = AXIAL, frame = "for-1", unit = "Bq/ml" } = {},
): PluginVolume {
  const [nx, ny, nz] = dims;
  const normal: Vec3 = [
    iop[1] * iop[5] - iop[2] * iop[4],
    iop[2] * iop[3] - iop[0] * iop[5],
    iop[0] * iop[4] - iop[1] * iop[3],
  ];
  const step = normal.map((n) => n * spacing[2]) as Vec3;
  const v = makeVolume(new Float32Array(nx * ny * nz), dims, iop, origin, spacing[0], spacing[1], step);
  const m = v.indexToWorld;
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++)
        v.data[(k * ny + j) * nx + i] = value([0, 4, 8].map((r) => m[r] * i + m[r + 1] * j + m[r + 2] * k + m[r + 3]) as Vec3);
  return {
    data: v.data, dims, spacing, indexToWorld: Array.from(m), worldToIndex: Array.from(v.worldToIndex),
    ipp: origin, iop, sliceStep: step, frameOfReferenceUid: frame, modality: "PT", unit, sliceThickness: null,
    seriesUid: uid, studyUid: "st",
  };
}

/** x<0 側は 100、x>0 側は 10。 */
const twoLevels = (p: Vec3) => (p[0] < 0 ? 100 : 10);
const rois: SeriesRoi[] = [
  { name: "target", shape: "ellipsoid", center: [-8, 0, 0], size: [8, 8, 8] },
  { name: "background", shape: "box", center: [8, 0, 0], size: [8, 8, 8] },
];
const request = (uids: string[], extra: SeriesRoi[] = rois) => ({
  frameOfReferenceUid: "for-1",
  rois: extra,
  series: uids.map((seriesUid): PluginSeriesRef => ({ seriesUid })),
});
const loader = (volumes: PluginVolume[]) => async (ref: PluginSeriesRef) => volumes.find((v) => v.seriesUid === ref.seriesUid) ?? null;

describe("シリーズ×ROI の統計表", () => {
  it("格子の違うシリーズでも、同じ患者座標の ROI が真値を返す", async () => {
    const volumes = [
      series("fine", twoLevels),
      series("coarse", twoLevels, { dims: [20, 40, 13], spacing: [2, 1, 3], origin: [-19, -19.5, -18] }),
      series("flipped", twoLevels, { iop: [-1, 0, 0, 0, 1, 0], origin: [20, -20, 20] }),
    ];
    const progress = vi.fn();
    const rows = await measurePluginRoiTable(loader(volumes), request(["fine", "coarse", "flipped"]), progress);
    expect(rows.map((r) => [r.seriesIndex, r.roiName, r.reason])).toEqual(
      [0, 1, 2].flatMap((i) => [[i, "target", null], [i, "background", null]]),
    );
    for (let i = 0; i < 3; i++) {
      const [t, b] = [rows[2 * i], rows[2 * i + 1]];
      expect(t.stats!.mean).toBe(100);
      expect(b.stats!.mean).toBe(10);
      expect(compareRoiValues(t.stats, b.stats).ratio.value).toBe(10);
    }
    // 1 mm 格子の直方体 8 mm は、両端を含んで 9^3 ボクセル
    expect(rows[1].stats!.n).toBe(729);
    let inSphere = 0;
    for (let x = -4; x <= 4; x++) for (let y = -4; y <= 4; y++) for (let z = -4; z <= 4; z++) if (x * x + y * y + z * z <= 16) inSphere++;
    expect(rows[0].stats!.n).toBe(inSphere);
    expect(progress.mock.calls.at(-1)).toEqual([3, 3]);
  });

  it("傾いた格子でも患者座標で当たる", async () => {
    const c = Math.cos(Math.PI / 6);
    const volumes = [series("tilted", twoLevels, { iop: [c, 0.5, 0, -0.5, c, 0], origin: [-7.32, -27.32, -20] })];
    const rows = await measurePluginRoiTable(loader(volumes), request(["tilted"]));
    expect(rows.map((r) => r.stats?.mean)).toEqual([100, 10]);
  });

  it("平面の多角形は最も近いスライスを測り、面の距離を返す", async () => {
    const square = (z: number): SeriesRoi => ({ name: "sq", shape: "polygon", verticesLps: [[-10.5, -2.5, z], [-5.5, -2.5, z], [-5.5, 2.5, z], [-10.5, 2.5, z]] });
    const volumes = [series("a", ([x, , z]) => (x < 0 ? 100 + z : 10))];
    const [row] = await measurePluginRoiTable(loader(volumes), request(["a"], [square(3.25)]));
    expect(row.stats!.n).toBe(25);
    expect(row.stats!.mean).toBe(103);
    expect(row.sliceOffsetMm).toBeCloseTo(0.25, 6);
  });

  it("座標系が違う行は値を作らず理由を出す（他の行は出る）", async () => {
    const volumes = [series("same", twoLevels), series("other", twoLevels, { frame: "for-2" })];
    const rows = await measurePluginRoiTable(loader(volumes), request(["same", "other"]));
    expect(rows.map((r) => [r.reason, r.stats === null])).toEqual([
      [null, false], [null, false], ["frame-of-reference", true], ["frame-of-reference", true],
    ]);
  });

  it("外・はみ出し・傾いた面・ボクセルなしは理由つきで値を出さない", async () => {
    const bad: SeriesRoi[] = [
      { name: "outside", shape: "ellipsoid", center: [100, 0, 0], size: [8, 8, 8] },
      { name: "partly", shape: "box", center: [19, 0, 0], size: [8, 8, 8] },
      { name: "between", shape: "ellipsoid", center: [0.5, 0.5, 0.5], size: [0.2, 0.2, 0.2] },
      { name: "oblique", shape: "polygon", verticesLps: [[0, 0, 0], [5, 0, 2], [0, 5, 0]] },
      { name: "plane-outside", shape: "polygon", verticesLps: [[0, 0, 40], [5, 0, 40], [0, 5, 40]] },
      { name: "plane-partly", shape: "polygon", verticesLps: [[18, 0, 0], [25, 0, 0], [18, 5, 0]] },
    ];
    const rows = await measurePluginRoiTable(loader([series("a", twoLevels)]), request(["a"], bad));
    expect(rows.map((r) => r.reason)).toEqual(["outside-volume", "partly-outside", "no-voxels", "oblique-plane", "outside-volume", "partly-outside"]);
    expect(rows.every((r) => r.stats === null)).toBe(true);
  });

  it("読めないシリーズは理由つきの行になり、残りは測る", async () => {
    const good = series("good", twoLevels);
    const load = async (ref: PluginSeriesRef) => {
      if (ref.seriesUid === "gap") throw new NonUniformSliceSpacingError("missing", 1, 2, "uneven");
      if (ref.seriesUid === "broken") throw new Error("boom");
      return ref.seriesUid === "good" ? good : null;
    };
    const rows = await measurePluginRoiTable(load, request(["gap", "broken", "none", "good"]));
    expect(rows.filter((r) => r.roiName === "target").map((r) => r.reason)).toEqual(["non-uniform-spacing", "load-failed", "no-geometry", null]);
  });

  it("ROI の指定が誤っていれば読み込まずに例外", async () => {
    const load = vi.fn(loader([]));
    const invalid = [
      { ...request(["a"]), frameOfReferenceUid: "" },
      request(["a"], []),
      request(["a"], [rois[0], rois[0]]),
      request(["a"], [{ name: "zero", shape: "box", center: [0, 0, 0], size: [0, 1, 1] }]),
      request([]),
    ];
    for (const r of invalid) await expect(measurePluginRoiTable(load, r)).rejects.toThrow("roiTable");
    expect(load).not.toHaveBeenCalled();
  });
});
