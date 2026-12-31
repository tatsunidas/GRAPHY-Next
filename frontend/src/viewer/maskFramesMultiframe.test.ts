/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 複数フレームの画像のマスク: 抽出（保存の形）→ 書き戻しで、各フレームの塗りが元のスライスに戻る。
 * 全スライスの URL が同じ SOP で、フレーム指定だけが違う。
 */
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
        cs.images.set(imageId, { referencedImageId: id, data: new Uint8Array(4) });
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
vi.mock("./roiMaskStore", () => ({ setRoiMaskMeta: () => {}, getRoiMaskMeta: () => undefined, getMaskSegments: () => [1] }));

import { extractMaskFrames, importMaskFrames, maskSlicesHavePositions, sopOfImageId, type MaskFramesInput } from "./maskFrames";

const plane = (i: number) => btoa(String.fromCharCode(...[0, 1, 2, 3].map((k) => (k === i ? 1 : 0))));

/** 3 フレームの並び。`withPosition` なら各フレームに別の位置。 */
function stack(url: (frame: number) => string, withPosition: boolean): string[] {
  return [0, 1, 2].map((z) => {
    const id = url(z);
    cs.meta.set(id, { rows: 2, columns: 2, ...(withPosition ? { imagePositionPatient: [0, 0, z * 2] } : {}) });
    return id;
  });
}
const vp = (ids: string[]) => ({ id: "vp", getImageIds: () => ids });
const planesOf = (id: string) => cs.labelmaps.get(id)!.map((lm) => Array.from(cs.images.get(lm)!.data).indexOf(1));

beforeEach(() => {
  cs.images.clear();
  cs.meta.clear();
  cs.labelmaps.clear();
});

const shapes: [string, (f: number) => string, boolean][] = [
  ["&frame= の並び（位置あり）", (z) => `wadouri:http://h/api/instances/9.1/file&frame=${z + 1}`, true],
  ["/frames/ の並び（位置あり）", (z) => `wadouri:http://h/api/instances/9.1/frames/${z}/file`, true],
];

describe("複数フレームの画像のマスクの保存と書き戻し", () => {
  it.each(shapes)("%s: 抽出にフレーム番号が入り、書き戻すと同じスライスに戻る", async (_name, url, withPosition) => {
    const ids = stack(url, withPosition);
    const input: MaskFramesInput = {
      rows: 2,
      columns: 2,
      segments: [{ number: 1, label: "a", color: null, frames: [0, 1, 2].map((z) => ({ referencedSopInstanceUid: "9.1", imagePositionPatient: null, referencedFrameNumbers: [z + 1], mask: plane(z) })) }],
    };
    const first = await importMaskFrames(vp(ids), input, "a");
    expect(planesOf(first!.segmentationId)).toEqual([0, 1, 2]);
    expect(maskSlicesHavePositions(first!.segmentationId)).toBe(true);
    const saved = extractMaskFrames(first!.segmentationId)!;
    expect(saved.segments[0].frames.map((f) => f.referencedFrameNumbers)).toEqual([[1], [2], [3]]);
    const again = await importMaskFrames(vp(ids), saved, "a");
    expect(planesOf(again!.segmentationId)).toEqual([0, 1, 2]);
  });

  it.each([
    ["&frame=", (z: number) => `wadouri:http://h/api/instances/9.1/file&frame=${z + 1}`],
    ["/frames/", (z: number) => `wadouri:http://h/api/instances/9.1/frames/${z}/file`],
    ["単一フレーム", (z: number) => `wadouri:http://h/api/instances/1.${z}/file`],
  ])("患者位置の無い並び（%s）の塗りは、保存の形に出さない", async (_name, url) => {
    const ids = stack(url, false);
    const res = await importMaskFrames(vp(ids), {
      rows: 2,
      columns: 2,
      segments: [{ number: 1, label: "a", color: null, frames: [{ referencedSopInstanceUid: sopOfImageId(ids[1]), imagePositionPatient: null, referencedFrameNumbers: ids[1].includes("9.1") ? [2] : null, mask: plane(3) }] }],
    }, "a");
    expect(planesOf(res!.segmentationId)).toEqual([-1, 3, -1]);
    expect(extractMaskFrames(res!.segmentationId)).toBeNull();
    // 抽出が空でも「全部消した」とは扱わない（保存済みの行を消さない）
    expect(maskSlicesHavePositions(res!.segmentationId)).toBe(false);
  });

  it("番号の無い古い保存は、位置で各スライスに戻る", async () => {
    const ids = stack(shapes[0][1], true);
    const res = await importMaskFrames(vp(ids), {
      rows: 2,
      columns: 2,
      segments: [{ number: 1, label: "a", color: null, frames: [0, 1, 2].map((z) => ({ referencedSopInstanceUid: "9.1", imagePositionPatient: [0, 0, z * 2], mask: plane(z) })) }],
    }, "a");
    expect(planesOf(res!.segmentationId)).toEqual([0, 1, 2]);
  });

  it("単一フレームの画像の保存の形は変わらない（番号の欄が無い）", async () => {
    const ids = stack((z) => `wadouri:http://h/api/instances/1.${z}/file`, true);
    const res = await importMaskFrames(vp(ids), {
      rows: 2,
      columns: 2,
      segments: [{ number: 1, label: "a", color: null, frames: [{ referencedSopInstanceUid: "1.1", imagePositionPatient: [0, 0, 2], mask: plane(3) }] }],
    }, "a");
    expect(Object.keys(extractMaskFrames(res!.segmentationId)!.segments[0].frames[0])).toEqual(["referencedSopInstanceUid", "imagePositionPatient", "mask"]);
  });
});
