/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** DICOM SEG の取り込みで、格子の違う面がそろえ直されること・当てられない面が理由ごとに数えられること。 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const cs = vi.hoisted(() => ({
  images: new Map<string, { referencedImageId?: string; data: Uint8Array }>(),
  meta: new Map<string, Record<string, unknown>>(),
  labelmaps: new Map<string, string[]>(),
}));

vi.mock("@cornerstonejs/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@cornerstonejs/core")>()),
  cache: {
    getImage: (id: string) => {
      const img = cs.images.get(id);
      return img && {
        referencedImageId: img.referencedImageId,
        voxelManager: {
          getScalarData: () => img.data,
          getAtIndex: (i: number) => img.data[i],
          setAtIndex: (i: number, v: number) => { img.data[i] = v; },
        },
      };
    },
  },
  imageLoader: {
    loadAndCacheImage: async () => undefined,
    createAndCacheDerivedLabelmapImages: (ids: string[]) => {
      const n = cs.labelmaps.size;
      return ids.map((id, z) => {
        const imageId = `lm${n}:${z}`;
        cs.images.set(imageId, { referencedImageId: id, data: new Uint8Array(Number(cs.meta.get(id)?.rows) * Number(cs.meta.get(id)?.columns)) });
        return { imageId };
      });
    },
  },
  metaData: { get: (type: string, id: string) => (type === "imagePlaneModule" ? cs.meta.get(id) : undefined) },
  getRenderingEngines: () => [],
}));
vi.mock("@cornerstonejs/tools", () => ({
  Enums: { SegmentationRepresentations: { Labelmap: "Labelmap" } },
  segmentation: {
    addSegmentations: (list: { segmentationId: string; representation: { data: { imageIds: string[] } } }[]) => {
      for (const s of list) cs.labelmaps.set(s.segmentationId, s.representation.data.imageIds);
    },
    getLabelmapImageIds: (id: string) => cs.labelmaps.get(id),
    addLabelmapRepresentationToViewport: () => {},
    triggerSegmentationEvents: { triggerSegmentationDataModified: () => {} },
    state: {},
    config: { color: {} },
  },
}));
vi.mock("./maskBridgeCore", () => ({ segmentRoiLabel: () => "a", selectSegmentIndices: (all: number[]) => all }));
vi.mock("./maskVolume", () => ({ maskMeshVolumeOf: () => null }));
vi.mock("./viewerContext", () => ({ getViewerContext: () => null }));
vi.mock("./phaseRoi", () => ({ scopeBaseOf: () => ({}) }));
const saved = vi.hoisted(() => new Map<string, { regrid?: unknown }>());
vi.mock("./roiMaskStore", () => ({ setRoiMaskMeta: (id: string, m: { regrid?: unknown }) => saved.set(id, m), getRoiMaskMeta: () => undefined, getMaskSegments: () => [1] }));

import { importMaskFrames, type MaskFrameSource, type MaskFramesInput } from "./maskFrames";

/** 4 行 6 列の 3 枚。 */
function stack(extra: Record<string, unknown> = {}): string[] {
  return [0, 1, 2].map((z) => {
    const id = `wadouri:http://h/api/instances/1.${z}/file`;
    cs.meta.set(id, {
      rows: 4, columns: 6, rowPixelSpacing: 1, columnPixelSpacing: 1, rowCosines: [1, 0, 0], columnCosines: [0, 1, 0],
      imagePositionPatient: [0, 0, z * 2], frameOfReferenceUID: "F", ...extra,
    });
    return id;
  });
}
const vp = (ids: string[]) => ({ id: "vp", getImageIds: () => ids });
const b64 = (v: number[]) => btoa(String.fromCharCode(...v));
const painted = (id: string) => cs.labelmaps.get(id)!.map((lm) => [...cs.images.get(lm)!.data].flatMap((v, i) => (v ? [i] : [])));

/** 180 度回した面（原点は画像の右下）。画像の画素 0 は、面の最後の画素。 */
const turned = (z: number, over: Partial<MaskFrameSource> = {}): MaskFrameSource => ({
  referencedSopInstanceUid: `1.${z}`,
  imagePositionPatient: [5, 3, z * 2],
  imageOrientationPatient: [-1, 0, 0, 0, -1, 0],
  pixelSpacing: [1, 1],
  mask: b64(Array.from({ length: 24 }, (_, i) => (i === 23 ? 1 : 0))),
  ...over,
});
const input = (frames: MaskFrameSource[], over: Partial<MaskFramesInput> = {}): MaskFramesInput => ({
  rows: 4, columns: 6, frameOfReferenceUid: "F", segments: [{ number: 1, label: "a", color: null, frames }], ...over,
});
const run = async (ids: string[], i: MaskFramesInput, strict = true) => (await importMaskFrames(vp(ids), i, "a", undefined, strict))!;

beforeEach(() => {
  cs.images.clear();
  cs.meta.clear();
  cs.labelmaps.clear();
  saved.clear();
});

describe("SEG の格子をそろえ直して取り込む", () => {
  it("回転した面は、参照元のスライスに画素単位で載り、内容が ROI に残る", async () => {
    const res = await run(stack(), input([turned(2), turned(0)]));
    expect(painted(res.segmentationId)).toEqual([[0], [], [0]]);
    expect(res.regrid).toEqual({ from: [6, 4], to: [6, 4], turn: "rot180" });
    expect(saved.get(res.segmentationId)!.regrid).toEqual(res.regrid);
  });

  it("参照元の無い面は、面の位置でスライスを決める", async () => {
    const res = await run(stack(), input([turned(1, { referencedSopInstanceUid: null })]));
    expect(painted(res.segmentationId)).toEqual([[], [0], []]);
  });

  it("同じ格子の面は今までどおりで、そろえ直しを残さない", async () => {
    const res = await run(stack(), input([turned(1, { imagePositionPatient: [0, 0, 2], imageOrientationPatient: [1, 0, 0, 0, 1, 0] })], { frameOfReferenceUid: "other" }));
    expect(painted(res.segmentationId)).toEqual([[], [23], []]);
    expect(res.regrid).toBeUndefined();
    expect(saved.get(res.segmentationId)!.regrid).toBeUndefined();
  });

  it.each([
    ["斜めの面", { imageOrientationPatient: [0.8, 0.6, 0, -0.6, 0.8, 0] }, {}, "oblique"],
    ["半画素ずれた面", { imagePositionPatient: [5.5, 3, 0] as [number, number, number] }, {}, "notInteger"],
    ["1 画素ずれて基準座標系が違う面", { imagePositionPatient: [6, 3, 0] as [number, number, number] }, { frameOfReferenceUid: "other" }, "shiftOtherSpace"],
    ["1 画素ずれて基準座標系の記録が無い面", { imagePositionPatient: [6, 3, 0] as [number, number, number] }, { frameOfReferenceUid: null }, "shiftOtherSpace"],
    ["別のスライスの位置", { imagePositionPatient: [5, 3, 2] as [number, number, number] }, {}, "positionMismatch"],
    ["別の基準座標系", {}, { frameOfReferenceUid: "other" }, "otherSpace"],
    ["表示中に無い参照元", { referencedSopInstanceUid: "9.9" }, {}, "otherSeries"],
    ["画素間隔が違い、基準座標系の記録が無い", { pixelSpacing: [2, 2] }, { frameOfReferenceUid: null }, "otherSpace"],
    ["外へのはみ出し", { pixelSpacing: [2, 2] }, {}, "outside"],
  ])("%sは載せず、理由を数える", async (_name, frame, over, why) => {
    const res = await run(stack(), input([turned(0, frame)], over));
    expect(res.segmentCount).toBe(0);
    expect(res.rejected).toMatchObject({ [why]: 1 });
    expect(Object.values(res.rejected).reduce((a, b) => a + b, 0)).toBe(1);
  });

  it("整数画素だけずれた面はそろえて載せ、向きと量を ROI に残す", async () => {
    // 向きも大きさも同じで、原点が右へ 2・下へ 1 画素
    const plain = turned(1, { imagePositionPatient: [2, 1, 2], imageOrientationPatient: [1, 0, 0, 0, 1, 0], mask: b64(Array.from({ length: 24 }, (_, i) => (i === 7 ? 1 : 0))) });
    const res = await run(stack(), input([plain]));
    expect(painted(res.segmentationId)).toEqual([[], [7 + 2 + 6], []]);
    expect(res.regrid).toEqual({ from: [6, 4], to: [6, 4], turn: "none", shift: { right: 2, down: 1, rightMm: 2, downMm: 1 } });
    expect(saved.get(res.segmentationId)!.regrid).toEqual(res.regrid);
  });

  it("半画素のずれは、右・下への量を返す", async () => {
    const res = await run(stack(), input([turned(0, { imagePositionPatient: [5.5, 3, 0] })]));
    expect(res.offset).toEqual([0.5, 0]);
  });

  it("行列数が違い、面に向き・間隔の記録が無ければ、今までどおり大きさの違いで断る", async () => {
    const frame = turned(0, { imageOrientationPatient: null, pixelSpacing: null, mask: b64([1, 0, 0, 0]) });
    const res = await run(stack(), input([frame], { rows: 2, columns: 2 }));
    expect(res.rejected.sizeMismatch).toBe(1);
    expect(res.segmentCount).toBe(0);
  });

  it("保存の復元（strict でない）は、向きの欄を見ない", async () => {
    const res = await run(stack(), input([turned(1)]), false);
    expect(painted(res.segmentationId)).toEqual([[], [23], []]);
  });
});
