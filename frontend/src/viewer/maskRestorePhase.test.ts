/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 時相のあるシリーズの塗り ROI の復元。どの時相も同じ患者座標なので、位置の近さで当てると、表示中の時相の
 * 画像に載ってしまう。塗った時相を表示するまで待ち、表示したらその画像に戻ること。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const cs = vi.hoisted(() => ({
  images: new Map<string, { referencedImageId?: string; data: Uint8Array }>(),
  labelmaps: new Map<string, string[]>(),
  toasts: [] as string[],
  saved: [] as unknown[],
  frames: new Map<string, Uint8Array>(),
  fetched: [] as string[],
}));
const z = (id: string) => Number(/z(\d)/.exec(id)![1]);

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
      return ids.map((id, k) => {
        const imageId = `lm${n}:${k}`;
        cs.images.set(imageId, { referencedImageId: id, data: new Uint8Array(4) });
        return { imageId };
      });
    },
  },
  metaData: {
    get: (type: string, id: string) =>
      type === "imagePlaneModule" ? { rows: 2, columns: 2, imagePositionPatient: [0, 0, z(id) * 2], rowPixelSpacing: 1, columnPixelSpacing: 1 } : undefined,
  },
  getRenderingEngines: () => [],
}));
vi.mock("@cornerstonejs/tools", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@cornerstonejs/tools")>()),
  segmentation: {
    addSegmentations: (list: { segmentationId: string; representation: { data: { imageIds: string[] } } }[]) => {
      for (const s of list) cs.labelmaps.set(s.segmentationId, s.representation.data.imageIds);
    },
    getLabelmapImageIds: (id: string) => cs.labelmaps.get(id),
    addLabelmapRepresentationToViewport: () => {},
    triggerSegmentationEvents: { triggerSegmentationDataModified: () => {} },
    state: { getSegmentations: () => [...cs.labelmaps.keys()].map((segmentationId) => ({ segmentationId })) },
    config: { color: {} },
  },
}));
vi.mock("./maskVolume", () => ({ maskMeshVolumeOf: () => null }));
vi.mock("./toast", () => ({ emitToast: (m: string) => cs.toasts.push(m) }));
vi.mock("../i18n/i18n", () => ({ tOutsideReact: (k: string) => k }));
vi.mock("./maskPersistenceApi", () => ({
  listMasks: async () => cs.saved,
  fetchMaskFrames: async (uid: string) => { cs.fetched.push(uid); return cs.frames.get(uid); },
  saveMask: async () => ({ version: 1 }),
  deleteMask: async () => undefined,
}));

import { encodeFrames } from "./maskPersistence";
import type { MaskFramesInput } from "./maskFrames";
import { resetMaskSaveState, restoreMasks } from "./maskSaveStore";
import { setViewerContext } from "./viewerContext";

type Url = (c: number, t: number, k: number) => string;
/** 1 枚 1 ファイル。 */
const files: Url = (c, t, k) => `wadouri:http://h/api/instances/s.${c}.${t}.${k}/file?z${k}`;
/** 全時相が 1 つのファイル（フレーム番号だけが違う）。 */
const multi: Url = (_c, t, k) => `wadouri:http://h/api/instances/multi/file?z${k}&frame=${t * 3 + k + 1}`;

const stack = (url: Url, c: number, t: number) => [0, 1, 2].map((k) => url(c, t, k));
function show(url: Url, c: number, t: number, over: { ids?: string[]; single?: boolean } = {}) {
  setViewerContext("vp", {
    patientKey: "p", studyUid: "st", seriesUid: "se", seriesLabel: "", c, t, z: 0, cCount: 2, tCount: 3,
    ...(over.single ? {} : { stackAt: (ci: number, ti: number) => stack(url, ci, ti) }),
  });
  return { id: "vp", getImageIds: () => over.ids ?? stack(url, c, t) };
}

async function save(uid: string, frame: { sop: string; numbers?: number[] }, origin: { c: number; t: number }) {
  const input: MaskFramesInput = {
    rows: 2, columns: 2,
    segments: [{ number: 1, label: "a", color: null, frames: [{
      referencedSopInstanceUid: frame.sop, imagePositionPatient: [0, 0, 2],
      ...(frame.numbers ? { referencedFrameNumbers: frame.numbers } : {}),
      mask: btoa(String.fromCharCode(0, 1, 0, 0)),
    }] }],
  } as never;
  cs.frames.set(uid, await encodeFrames(input));
  const scope = { studyUid: "st", seriesUid: "se", z: "all", ...origin };
  cs.saved.push({ maskUid: uid, patientKey: "p", seriesUid: "se", frameCount: 1, version: 1, meta: JSON.stringify({ patientKey: "p", label: "m", scope, origin: scope }) });
}
/** 塗られた画像（元の画像の ID）。 */
const painted = () => [...cs.images.values()].filter((i) => i.data.includes(1)).map((i) => i.referencedImageId);

beforeEach(() => {
  for (const m of [cs.images, cs.labelmaps, cs.frames]) m.clear();
  for (const l of [cs.toasts, cs.saved, cs.fetched]) l.length = 0;
  resetMaskSaveState();
});

describe("時相のあるシリーズの塗りの復元", () => {
  it("対照: 塗った時相を表示していれば、その画像に戻る", async () => {
    await save("m", { sop: "s.0.2.1" }, { c: 0, t: 2 });
    expect(await restoreMasks("p", show(files, 0, 2))).toBe(1);
    expect(painted()).toEqual([files(0, 2, 1)]);
    expect(cs.toasts).toEqual([]);
  });

  it("別の時相を表示している間は載せず、塗った時相を表示したらその画像に戻る。知らせと画素の読み直しは 1 回", async () => {
    await save("m", { sop: "s.0.2.1" }, { c: 0, t: 2 });
    expect(await restoreMasks("p", show(files, 0, 0))).toBe(0);
    expect(await restoreMasks("p", show(files, 0, 1))).toBe(0);
    expect(painted()).toEqual([]);
    expect(cs.toasts).toEqual(["maskPersist.otherPhase"]);
    expect(cs.fetched).toEqual(["m"]);
    expect(await restoreMasks("p", show(files, 0, 2))).toBe(1);
    expect(painted()).toEqual([files(0, 2, 1)]);
  });

  it("別のチャンネルの塗りも載せない", async () => {
    await save("m", { sop: "s.1.0.1" }, { c: 1, t: 0 });
    await restoreMasks("p", show(files, 0, 0));
    expect(painted()).toEqual([]);
  });

  it("全時相が 1 つのファイルの画像は、フレーム番号で時相を決める。番号の無い保存は、記録した時相で決める", async () => {
    await save("numbered", { sop: "multi", numbers: [8] }, { c: 0, t: 2 });
    await save("old", { sop: "multi" }, { c: 0, t: 1 });
    await restoreMasks("p", show(multi, 0, 0));
    expect(painted()).toEqual([]);
    await restoreMasks("p", show(multi, 0, 2));
    expect(painted()).toEqual([multi(0, 2, 1)]);
    await restoreMasks("p", show(multi, 0, 1));
    expect(painted()).toEqual([multi(0, 2, 1), multi(0, 1, 1)]);
  });

  it("取り込み直して SOP が変わった保存は、記録した時相の、位置が合う画像に戻る", async () => {
    await save("m", { sop: "gone" }, { c: 0, t: 1 });
    await restoreMasks("p", show(files, 0, 0));
    expect(painted()).toEqual([]);
    await restoreMasks("p", show(files, 0, 1));
    expect(painted()).toEqual([files(0, 1, 1)]);
  });

  it("時相の無いシリーズと、塗った時相の合成表示は、従来どおり位置で戻す", async () => {
    await save("m", { sop: "gone" }, { c: 0, t: 0 });
    await restoreMasks("p", show(files, 0, 0, { single: true }));
    expect(painted()).toEqual([files(0, 0, 1)]);
    resetMaskSaveState();
    cs.images.clear();
    cs.labelmaps.clear();
    const slab = [0, 1, 2].map((k) => `slab:z${k}`);
    await restoreMasks("p", show(files, 0, 0, { ids: slab }));
    expect(painted()).toEqual(["slab:z1"]);
  });
});
