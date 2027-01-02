/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// SEG の書き出し要求: 画素間隔・厚み・向き・行数と列数は参照元のスライスごとに取り、取れないときは送らない。
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SegExportRequest } from "../api";

const planes = new Map<string, Record<string, unknown>>();
const exportDicomSeg = vi.fn(async (_req: SegExportRequest) => ({ seriesInstanceUid: "s", sopInstanceUid: "i" }));

vi.mock("@cornerstonejs/core", () => ({
  cache: {
    getImage: (lm: string) => {
      const k = Number(lm.slice(2));
      const size = 4;
      const data = new Uint8Array(size);
      data[0] = 1;
      return { referencedImageId: `wadouri:/instances/sop${k}/file`, voxelManager: { getScalarData: () => data } };
    },
  },
  imageLoader: { loadAndCacheImage: async () => undefined },
  metaData: { get: (type: string, id: string) => (type === "imagePlaneModule" ? planes.get(id) : { studyInstanceUID: "st", seriesInstanceUID: "se" }), addProvider: () => undefined },
}));
vi.mock("@cornerstonejs/tools", () => ({
  segmentation: { getLabelmapImageIds: () => ["lm0", "lm1", "lm2"], state: {}, config: { color: {} } },
}));
vi.mock("../api", () => ({ exportDicomSeg: (r: SegExportRequest) => exportDicomSeg(r), deleteSeries: vi.fn() }));
vi.mock("./maskPhases", () => ({ phaseInfo: () => null, phasePlaneSets: () => null, phaseStacksOfMask: () => undefined, preparePlaneMetadata: vi.fn() }));
vi.mock("./phaseStacks", () => ({ phaseOfImage: () => null }));
vi.mock("./roiMaskStore", () => ({ getRoiMaskMeta: () => undefined, setRoiMaskMeta: vi.fn(), getMaskSegments: () => [1] }));
vi.mock("./roi3d", () => ({ maskVolumeStats: () => null }));
vi.mock("./aiMaskBaseline", () => ({ BASELINE_KEY: "b", recordEditsSinceConfirm: vi.fn() }));
vi.mock("./aiMaskOrigin", () => ({ aiOriginOfCustom: () => null }));

import { exportMaskAsSeg, segExportRefusal } from "./segExport";

const AXIAL = [1, 0, 0, 0, 1, 0];
function setSlices(change: (k: number) => Record<string, unknown> = () => ({})) {
  planes.clear();
  for (let k = 0; k < 3; k++) {
    planes.set(`wadouri:/instances/sop${k}/file`, {
      rows: 2, columns: 2, imageOrientationPatient: AXIAL, imagePositionPatient: [0, 0, 2 * k],
      rowPixelSpacing: 0.4, columnPixelSpacing: 0.7, sliceThickness: 2, ...change(k),
    });
  }
}
const sent = () => exportDicomSeg.mock.calls[0][0];
const geometries = () => sent().segments[0].frames.map((f) => f.geometry);

describe("exportMaskAsSeg の幾何", () => {
  beforeEach(() => exportDicomSeg.mockClear());

  it("全スライスが同じなら、フレームに幾何を付けない（今までと同じ要求）", async () => {
    setSlices();
    expect((await exportMaskAsSeg("m")).ok).toBe(true);
    expect(sent()).toMatchObject({ rows: 2, columns: 2, pixelSpacing: [0.4, 0.7], sliceThickness: 2, spacingBetweenSlices: 2 });
    expect(geometries()).toEqual([undefined, undefined, undefined]);
  });

  it("画素間隔・厚みの違うスライスには、そのスライスの値を付ける", async () => {
    setSlices((k) => (k === 2 ? { rowPixelSpacing: 0.8, columnPixelSpacing: 0.6, sliceThickness: 5 } : {}));
    await exportMaskAsSeg("m");
    expect(geometries()).toEqual([undefined, undefined, { imageOrientationPatient: AXIAL, pixelSpacing: [0.8, 0.6], sliceThickness: 5 }]);
    expect(sent().spacingBetweenSlices).toBe(2);
  });

  it("向きの違うスライスが混ざれば、中心間距離を書かない", async () => {
    const tilted = [1, 0, 0, 0, 0.98, 0.199];
    setSlices((k) => (k === 1 ? { imageOrientationPatient: tilted } : {}));
    await exportMaskAsSeg("m");
    expect(geometries()[1]?.imageOrientationPatient).toEqual(tilted);
    expect(sent().spacingBetweenSlices).toBe(0);
  });

  it.each([
    ["どのスライスにも無い", () => true],
    ["1 枚だけ無い", (k: number) => k === 2],
  ])("画素間隔の記録が%sなら送らない", async (_name, missing) => {
    setSlices((k) => (missing(k) ? { rowPixelSpacing: null, columnPixelSpacing: null } : {}));
    const r = await exportMaskAsSeg("m");
    expect(r).toEqual({ ok: false, reason: "noSpacing" });
    expect(r.ok ? null : segExportRefusal(r)).toEqual(["roiMgr.exportSegNoSpacing"]);
    expect(exportDicomSeg).not.toHaveBeenCalled();
  });

  it("縦横比だけの間隔は、画素間隔が無い扱い", async () => {
    setSlices(() => ({ pixelSpacingIsAspectOnly: true }));
    expect(await exportMaskAsSeg("m")).toEqual({ ok: false, reason: "noSpacing" });
  });

  it("行数・列数がそろわなければ送らず、2 つの大きさを返す", async () => {
    setSlices((k) => (k === 2 ? { rows: 4, columns: 3 } : {}));
    expect(await exportMaskAsSeg("m")).toEqual({ ok: false, reason: "sizeMismatch", sizes: ["2×2", "4×3"] });
    expect(exportDicomSeg).not.toHaveBeenCalled();
  });
});
