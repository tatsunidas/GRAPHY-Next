/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const lv = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("./scene3d", () => ({ getObjectLabelVolume: () => lv.current }));

import { createLutRoiSource3d } from "./lutRoiHistogram3d";
import { addSceneObject, clearSceneObjects, selectSceneObject, type SceneObject } from "./scene3dStore";

const geom = { dims: [4, 4, 1] as [number, number, number], spacing: [1, 1, 1] as [number, number, number], origin: [0, 0, 0] as [number, number, number], direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
const scalars = Float32Array.from({ length: 16 }, (_, i) => i);
const source = createLutRoiSource3d(() => ({ scalars, geom, unit: "HU" }));
const compute = (unit = "HU") => source.compute({ target: "selected", scope: "slice", groupId: null, lo: 0, hi: 15, unit, isStale: () => false });
const obj = (id: string, kind: SceneObject["kind"]): SceneObject => ({ id, kind, name: id, color: [1, 0, 0], opacity: 1, visible: true, displayMode: "float", representation: "surface" });

beforeEach(() => {
  clearSceneObjects();
  addSceneObject(obj("roi-1", "roi"));
  addSceneObject(obj("mesh-1", "mesh"));
  lv.current = { geom, data: Uint8Array.from({ length: 16 }, (_, i) => (i < 3 ? 1 : 0)), voxelMm3: 1 };
});

describe("3D の ROI 内のヒストグラム", () => {
  it("一覧で選んでいる ROI の内側だけを数え、欄と一覧の選択は同じ", async () => {
    expect(await compute()).toMatchObject({ ok: false, reason: "noSelection" });
    source.selectRoi!("roi-1");
    expect(source.rois!()).toEqual({ items: [{ id: "roi-1", name: "roi-1" }], selectedId: "roi-1" });
    expect(await compute()).toMatchObject({ ok: true, pixels: 3, outOfRange: 0 });
  });
  it("メッシュ・単位の違いは数えない", async () => {
    selectSceneObject("mesh-1");
    expect(await compute()).toMatchObject({ ok: false, reason: "mesh" });
    selectSceneObject("roi-1");
    expect(await compute("SUV")).toMatchObject({ ok: false, reason: "unitChanged" });
  });
});
