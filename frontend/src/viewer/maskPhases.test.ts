import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  const images = new Map<string, { referencedImageId: string; sizeInBytes: number; data: Uint8Array; voxelManager: unknown }>();
  const segs = new Map<string, { representationData: { Labelmap: { imageIds: string[] } } }>();
  let seq = 0;
  const make = (source: string) => {
    const data = new Uint8Array(4);
    const imageId = `derived:${++seq}`;
    images.set(imageId, {
      referencedImageId: source, sizeInBytes: 4, data,
      voxelManager: { getScalarData: () => data, setAtIndex: (i: number, v: number) => { data[i] = v; } },
    });
    return { imageId };
  };
  const manager = {
    _stackLabelmapImageIdReferenceMap: new Map<string, unknown>(),
    _labelmapImageIdReferenceMap: new Map<string, string[]>(),
    updateLabelmapSegmentationImageReferences: vi.fn(),
  };
  return { images, segs, make, manager, cacheable: { value: true } };
});
vi.mock("@cornerstonejs/core", () => ({
  cache: { getImage: (id: string) => h.images.get(id), isCacheable: () => h.cacheable.value },
  imageLoader: {
    createAndCacheDerivedLabelmapImages: (ids: string[]) => ids.map(h.make),
    loadAndCacheImage: () => Promise.resolve(),
  },
  metaData: { get: () => undefined },
}));
vi.mock("@cornerstonejs/tools", () => ({
  segmentation: {
    state: { getSegmentation: (id: string) => h.segs.get(id), getViewportIdsWithSegmentation: () => ["vp"] },
    defaultSegmentationStateManager: h.manager,
  },
}));
vi.mock("./segMetadata", () => ({ hasPlaneMetadata: () => true }));

import { adoptPhaseMask, phaseInfo, phasePlaneSets, phaseTimeOf, resetMaskPhases, setMaskPhase, showPhaseMasks, splitPhaseMask } from "./maskPhases";
import { registerPhaseStacks } from "./phaseStacks";
import { getRoiMaskMeta, setRoiMaskMeta } from "./roiMaskStore";

const stacks = [0, 1, 2].map((t) => [`t${t}z0`, `t${t}z1`]);
registerPhaseStacks(stacks);
let n = 0;
let id: string;
const shownIds = () => h.segs.get(id)!.representationData.Labelmap.imageIds;
const refs = () => shownIds().map((i) => h.images.get(i)!.referencedImageId);
const paint = () => { h.images.get(shownIds()[0])!.data[0] = 1; };
const painted = () => h.images.get(shownIds()[0])!.data[0];
const create = (mode: "shared" | "each", t: number) => {
  h.segs.set(id, { representationData: { Labelmap: { imageIds: stacks[t].map((s) => h.make(s).imageId) } } });
  setRoiMaskMeta(id, { scope: { z: "all", c: 0, t } });
  adoptPhaseMask(id, stacks, t, mode);
};

beforeEach(() => {
  resetMaskPhases();
  h.cacheable.value = true;
  id = `seg-${++n}`;
});

describe("maskPhases", () => {
  it("共有: 時相を切り替えても同じ画素で、参照先が表示中の時相になる。保存は時相 1 を参照", () => {
    create("shared", 1);
    paint();
    const before = shownIds();
    setMaskPhase(id, 2);
    expect(shownIds()).toBe(before);
    expect(refs()).toEqual(stacks[2]);
    expect(painted()).toBe(1);
    expect(phaseInfo(id)).toEqual({ mode: "shared", current: 2, count: 3 });
    expect(phasePlaneSets(id)!.map((p) => [p.t, p.sourceIds])).toEqual([[0, stacks[0]]]);
    expect(getRoiMaskMeta(id)!.scope!.t).toBe("all");
  });
  it("時相ごと: ほかの時相は空で、戻ると塗りが残る。開いた時相だけを持つ", () => {
    create("each", 0);
    paint();
    expect(phasePlaneSets(id)!.length).toBe(1);
    showPhaseMasks(stacks[1]);
    expect(refs()).toEqual(stacks[1]);
    expect(painted()).toBe(0);
    showPhaseMasks(stacks[0]);
    expect(painted()).toBe(1);
    expect(phasePlaneSets(id)!.map((p) => p.t)).toEqual([0, 1]);
  });
  it("時相のどれでもない並びでは何も変えない", () => {
    create("shared", 0);
    showPhaseMasks(["other0", "other1"]);
    expect(refs()).toEqual(stacks[0]);
  });
  it("分けると全時相に同じ形が写り、以後は別々", async () => {
    create("shared", 1);
    paint();
    h.manager._stackLabelmapImageIdReferenceMap.set(id, new Map());
    h.manager._labelmapImageIdReferenceMap.set(`${id}-t0z0`, ["base"]);
    h.manager._labelmapImageIdReferenceMap.set(`${id}0-t0z0`, ["other"]);
    expect(await splitPhaseMask(id)).toBe("ok");
    // 分ける前の対応は残さない（ほかの塗りの対応は残す）
    expect(h.manager._stackLabelmapImageIdReferenceMap.has(id)).toBe(false);
    expect([...h.manager._labelmapImageIdReferenceMap.keys()]).toEqual([`${id}0-t0z0`]);
    expect(h.manager.updateLabelmapSegmentationImageReferences).toHaveBeenCalledWith("vp", id);
    h.manager._labelmapImageIdReferenceMap.clear();
    expect(getRoiMaskMeta(id)!.phase).toBe("each");
    expect(phasePlaneSets(id)!.map((p) => [p.t, h.images.get(p.labelmapIds[0])!.data[0]])).toEqual([[0, 1], [1, 1], [2, 1]]);
    setMaskPhase(id, 2);
    h.images.get(shownIds()[0])!.data[0] = 0;
    setMaskPhase(id, 1);
    expect(painted()).toBe(1);
    expect(await splitPhaseMask(id)).toBe("noop");
  });
  it("メモリに載らなければ分けずに共有のまま", async () => {
    create("shared", 0);
    h.cacheable.value = false;
    expect(await splitPhaseMask(id)).toBe("tooLarge");
    expect(phaseInfo(id)!.mode).toBe("shared");
  });
  it("時相の範囲を持たない塗りは、参照元の時相を single として返す", () => {
    expect(phaseTimeOf("plain", "t2z1")).toEqual({ scope: "single", count: 3, at: 3 });
    expect(phaseTimeOf("plain", "x")).toBeUndefined();
  });
});
