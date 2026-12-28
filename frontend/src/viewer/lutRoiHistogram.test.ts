/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 2D の収集: 塗りの segment・シリーズ / 患者の違い・行の選択・グループの選択肢。Cornerstone は偽物。
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  annotations: [] as unknown[],
  selected: [] as string[],
  segmentations: [] as string[],
  labelmaps: new Map<string, number[]>(),
  masks: new Map<string, { labelmapIds: string[]; sourceIds: string[] }>(),
}));

vi.mock("@cornerstonejs/core", () => ({
  cache: {
    getImage: (id: string) => {
      const data = state.labelmaps.get(id);
      return data ? { voxelManager: { getScalarDataLength: () => data.length, getAtIndex: (i: number) => data[i] } } : undefined;
    },
  },
  eventTarget: new EventTarget(),
  Enums: { Events: { STACK_NEW_IMAGE: "stack" } },
}));
vi.mock("@cornerstonejs/tools", () => ({
  annotation: {
    state: { getAllAnnotations: () => state.annotations },
    selection: { getAnnotationsSelected: () => state.selected },
    visibility: { isAnnotationVisible: () => true },
  },
  segmentation: { state: { getSegmentations: () => state.segmentations.map((segmentationId) => ({ segmentationId })) } },
  Enums: { Events: {} },
}));
vi.mock("./pixelCalibration", () => ({
  resolveValueUnit: () => "HU",
  readModalitySlice: async () => ({ values: Float32Array.from({ length: 16 }, (_, i) => i), width: 4, height: 4, unit: "HU" }),
}));
vi.mock("./roiStatsStore", () => ({ roiInsidePixelIndices: () => Int32Array.of(0, 1) }));
vi.mock("./roiBooleanOps", () => ({ readMask: (id: string) => state.masks.get(id) ?? null }));
vi.mock("./segmentation", () => ({ getSegmentVisible: () => true }));
vi.mock("./roi3d", () => ({ solidPlaneOf: () => null }));
// roiRows（行の鍵）が引く種類の判定は、ここでは使わない（本物は Cornerstone のツールを読み込む）。
vi.mock("./roiKind", () => ({ annotationRoiKind: () => "area", isRoiKind: () => true }));

import { createLutRoiSource2d, type LutRoi2dContext } from "./lutRoiHistogram";
import { setRoiMaskMeta } from "./roiMaskStore";
import { setRoiRowSelection } from "./roiRowSelection";
import { paintedRowKey } from "./roiRows";

const ctx: LutRoi2dContext = { imageIds: ["i0", "i1"], currentImageId: "i0", patientKey: "p", view: { seriesUid: "S", c: 0, t: 0 } };
const source = createLutRoiSource2d(() => ctx);
const compute = (target: "selected" | "group", groupId: string | null = null, unit = "HU") =>
  source.compute({ target, scope: "slice", groupId, lo: 0, hi: 15, unit, isStale: () => false });

beforeEach(() => {
  state.annotations = [];
  state.selected = [];
  state.segmentations = ["m"];
  // segment 1 が 3 画素、segment 2 が 2 画素
  state.labelmaps = new Map([["l0", [1, 1, 1, 2, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]]]);
  state.masks = new Map([["m", { labelmapIds: ["l0"], sourceIds: ["i0"] }]]);
  setRoiMaskMeta("m", { patientKey: "p", scope: { seriesUid: "S" }, segments: [1, 2], groupId: "g", groupName: "G 1" });
  setRoiRowSelection(new Set());
});

describe("2D の収集", () => {
  it("塗りは選んだ行の segment だけを数える", async () => {
    setRoiRowSelection(new Set([paintedRowKey("m", 2)]));
    expect(await compute("selected")).toMatchObject({ ok: true, pixels: 2 });
    setRoiRowSelection(new Set([paintedRowKey("m", 1), paintedRowKey("m", 2)]));
    expect(await compute("selected")).toMatchObject({ ok: true, pixels: 5 });
  });

  it("別のシリーズ・別の患者の塗りは数えない", async () => {
    setRoiRowSelection(new Set([paintedRowKey("m", 1)]));
    setRoiMaskMeta("m", { scope: { seriesUid: "OTHER" } });
    expect(await compute("selected")).toMatchObject({ ok: false, reason: "otherSeries" });
    setRoiMaskMeta("m", { scope: { seriesUid: "S" }, patientKey: "q" });
    expect(await compute("selected")).toMatchObject({ ok: false, reason: "otherSeries" });
  });

  it("塗りの対応するスライスがスタックに無ければ、0 件ではなく読めないと返す", async () => {
    setRoiRowSelection(new Set([paintedRowKey("m", 1)]));
    state.masks.set("m", { labelmapIds: ["l0"], sourceIds: ["thick:0"] });
    expect(await compute("selected")).toMatchObject({ ok: false, reason: "unreadable" });
  });

  it("形の ROI は注釈の選択で選ぶ", async () => {
    state.annotations = [{ annotationUID: "a", metadata: { toolName: "RectangleROI", referencedImageId: "i0" }, data: {} }];
    expect(await compute("selected")).toMatchObject({ ok: false, reason: "noSelection" });
    state.selected = ["a"];
    expect(await compute("selected")).toMatchObject({ ok: true, pixels: 2 });
  });

  it("表示中のスライスにあるグループだけを出し、グループは全部の行を数える", async () => {
    expect(source.groups!()).toEqual([{ id: "g", name: "G 1" }]);
    expect(await compute("group", "g")).toMatchObject({ ok: true, pixels: 5 });
    ctx.currentImageId = "i1";
    expect(source.groups!()).toEqual([]);
    ctx.currentImageId = "i0";
  });

  it("単位が変わっていたら出さない", async () => {
    setRoiRowSelection(new Set([paintedRowKey("m", 1)]));
    expect(await compute("selected", null, "SUV")).toMatchObject({ ok: false, reason: "unitChanged" });
  });
});
