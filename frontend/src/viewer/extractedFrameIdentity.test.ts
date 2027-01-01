/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * backend がフレームを切り出して配る画像（`/instances/{sop}/frames/N/file`。SEG・核医学の断層・Parametric Map）は、
 * 「元のファイルの SOP とフレーム番号」で指す。切り出した画像のメタデータは別の SOP を持つので、
 * それを使うと焼き込みマスクが当たらず、ROI が元のフレームに戻らない。
 * モザイクのタイルも同じ形の URL だが、番号はファイルのフレームではない。
 */
import * as core from "@cornerstonejs/core";
import { annotation as csAnnotation } from "@cornerstonejs/tools";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AnonSeriesMask } from "../api";
import { polygonsToPaint } from "../viewer2d/burnMaskPaint";
import type { SavedRoi } from "./roiPersistence";

const engines: Array<{ getViewports: () => Array<{ getImageIds: () => string[] }> }> = [];
vi.mock("@cornerstonejs/core", async (importOriginal) => {
  const orig = await importOriginal<typeof import("@cornerstonejs/core")>();
  return { ...orig, getRenderingEngines: () => engines };
});

import { frameNumberOfImageId, frameOfImageId, sourceOfImageId } from "./imageId";
import { maskPolygonFrom } from "./anonMaskExport";
import { collectRoisForPatient, resolveImageId, sopIndex, sopOfImageId } from "./roiRestore";

/** 読み込んだ画像のメタデータの SOP。 */
const loaded = new Map<string, string>();
const frameId = (sop: string, n: number) => `wadouri:http://localhost:1/api/instances/${sop}/frames/${n}/file`;

const NM = "1.2.3.100";
const NM_IDS = [0, 1, 2, 3].map((n) => frameId(NM, n));
const MOSAIC = "1.2.3.200";
const TILES = [0, 1, 2].map((n) => frameId(MOSAIC, n));

beforeEach(() => {
  engines.length = 0;
  loaded.clear();
  NM_IDS.forEach((id, n) => loaded.set(id, `${NM}.${n + 1}`));
  TILES.forEach((id) => loaded.set(id, MOSAIC));
  vi.spyOn(core.metaData, "get").mockImplementation(((type: string, id: string) =>
    type === "sopCommonModule" && loaded.has(id) ? { sopInstanceUID: loaded.get(id) } : undefined) as never);
});

const polygon = (frames: number[]): AnonSeriesMask => ({
  seriesUid: "s",
  frames: [],
  rects: [],
  polygons: [{ xs: [0, 4, 4], ys: [0, 0, 4], sopInstanceUids: [NM], frames }],
});

describe("切り出したフレームは、元のファイルの SOP とフレーム番号で指す", () => {
  it("SOP は元のファイル、フレームは URL の番号", () => {
    expect(sopOfImageId(NM_IDS[2])).toBe(NM);
    expect(frameOfImageId(NM_IDS[2])).toBe(2);
    expect(frameNumberOfImageId(NM_IDS[2])).toBe(3);
  });

  it("モザイクのタイル番号はファイルのフレーム番号にしない", () => {
    expect(frameOfImageId(TILES[2])).toBeNull();
    expect(sourceOfImageId(TILES[2])).toEqual({ sop: MOSAIC, frame: 0, tile: true, tileIndex: 2 });
    expect(frameNumberOfImageId(TILES[2])).toBe(3);
  });

  it("全フレーム対象のマスクはどのフレームにも塗り、1 フレームのマスクはそのフレームだけに塗る", () => {
    for (const id of NM_IDS) expect(polygonsToPaint(polygon([]), sourceOfImageId(id))).toHaveLength(1);
    expect(NM_IDS.map((id) => polygonsToPaint(polygon([2]), sourceOfImageId(id))?.length)).toEqual([0, 0, 1, 0]);
  });

  it("元のファイルが分からない画像と、当たるマスクのあるモザイクは、判定できない（塗れていないと知らせる）", () => {
    expect(polygonsToPaint(polygon([]), sourceOfImageId("graphy-thickslab:x"))).toBeNull();
    const mosaicMask = polygon([]);
    mosaicMask.polygons![0].sopInstanceUids = [MOSAIC];
    expect(polygonsToPaint(mosaicMask, sourceOfImageId(TILES[1]))).toBeNull();
    expect(polygonsToPaint(polygon([]), sourceOfImageId(TILES[1]))).toEqual([]);
  });

  it("タイル内の座標のマスクは、表示中のタイルに塗る。タイルの指定があればそのタイルだけ。タイルでない画像には塗れない", () => {
    const tiled = (frames: number[]): AnonSeriesMask => ({
      ...polygon(frames),
      polygons: [{ ...polygon(frames).polygons![0], sopInstanceUids: [MOSAIC], mosaicTile: true }],
    });
    expect(TILES.map((id) => polygonsToPaint(tiled([]), sourceOfImageId(id))?.length)).toEqual([1, 1, 1]);
    expect(TILES.map((id) => polygonsToPaint(tiled([2]), sourceOfImageId(id))?.length)).toEqual([0, 0, 1]);
    const whole = { sop: MOSAIC, frame: 0, tile: false };
    expect(polygonsToPaint(tiled([]), whole)).toBeNull();
    expect(polygonsToPaint(tiled([2]), whole)).toBeNull();
  });

  it("URL から元のファイルが分からない画像は、メタデータの SOP で当たれば塗り、当たらなくても「マスクが無い」とは言わない", () => {
    const shown = { sop: null, frame: 0, tile: false };
    expect(polygonsToPaint(polygon([]), { ...shown, metadataSop: NM })).toHaveLength(1);
    expect(polygonsToPaint(polygon([]), { ...shown, metadataSop: "9.9" })).toBeNull();
  });

  it("「描いたフレームだけ」の登録は、そのフレーム番号を持つ。モザイクのタイルは番号を持たない", () => {
    const corners: [number, number][] = [[0, 0], [8, 0], [8, 8], [0, 8]];
    const nm = maskPolygonFrom("RectangleROI", corners, true, NM_IDS[2], "drawnFrameOnly");
    expect(nm).toMatchObject({ polygon: { sopInstanceUids: [NM], frames: [2] } });
    const mosaic = maskPolygonFrom("RectangleROI", corners, true, TILES[2], "drawnFrameOnly");
    expect(mosaic).toMatchObject({ polygon: { sopInstanceUids: [MOSAIC], frames: [] } });
  });
});

describe("ROI の復元と保存", () => {
  it("フレーム番号の画像へ戻る。積みに無いフレームの ROI は載せない", () => {
    const index = sopIndex(NM_IDS);
    expect(resolveImageId(index, NM, 3)).toBe(NM_IDS[3]);
    expect(resolveImageId(sopIndex(NM_IDS.slice(0, 2)), NM, 3)).toBeNull();
    expect(resolveImageId(sopIndex([NM_IDS[0]]), NM, 3)).toBeNull();
  });

  it("以前の保存（切り出したフレームの SOP）は、そのフレームへ戻る", () => {
    expect(resolveImageId(sopIndex(NM_IDS), `${NM}.3`)).toBe(NM_IDS[2]);
  });

  it("番号を持たない保存は、従来どおり先頭", () => {
    expect(resolveImageId(sopIndex(NM_IDS), NM)).toBe(NM_IDS[0]);
    expect(resolveImageId(sopIndex(TILES), MOSAIC)).toBe(TILES[0]);
  });

  const roi = (uid: string, sop: string, frame?: number): SavedRoi => ({
    roiUid: uid,
    tool: "Length",
    sopInstanceUid: sop,
    ...(frame === undefined ? {} : { frame }),
    points: [[1, 1, 0], [2, 2, 0]],
  });

  it("開いている画像の ROI が消えていれば削除。開いていないフレームの ROI は持ち越す", () => {
    vi.spyOn(csAnnotation.state, "getAllAnnotations").mockReturnValue([]);
    engines.push({ getViewports: () => [{ getImageIds: () => NM_IDS.slice(0, 2) }] });
    const saved = [roi("shown", NM, 1), roi("shown-old", `${NM}.2`), roi("other-frame", NM, 3), roi("other-old", `${NM}.4`)];
    expect(collectRoisForPatient("p", saved).map((r) => r.roiUid)).toEqual(["other-frame", "other-old"]);
  });
});
