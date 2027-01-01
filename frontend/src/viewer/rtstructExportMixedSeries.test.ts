// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 2 つ以上のシリーズに ROI があるときの RTSTRUCT の書き出し。送る要求の中で、どの輪郭も、
 * その ROI が載っている画像のシリーズ・基準座標系を指すこと（先頭の ROI のシリーズにまとめない）。
 * 注釈と塗りは Cornerstone の実物の状態に置き、HTTP の要求だけを横取りして見る。
 */
import { cache, metaData } from "@cornerstonejs/core";
import { annotation as csAnnotation, Enums as csToolsEnums, segmentation as csSeg } from "@cornerstonejs/tools";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { exportRoisAsRtStruct } from "./rtstructExport";

interface Img { sop: string; study: string; series: string; frameOfRef: string; z: number }
const IMAGES: Img[] = [
  { sop: "ct.1", study: "S1", series: "CT", frameOfRef: "F1", z: 0 },
  { sop: "mr.1", study: "S1", series: "MR", frameOfRef: "F1", z: 7 },
  { sop: "pt.1", study: "S1", series: "PT", frameOfRef: "F2", z: 40 },
];
const idOf = (i: Img) => `wadouri:http://localhost:1/api/instances/${i.sop}/file`;
const byId = new Map(IMAGES.map((i) => [idOf(i), i]));
const bySop = new Map(IMAGES.map((i) => [i.sop, i]));

const provider = (type: string, query: unknown) => {
  const i = byId.get(String(query));
  if (!i) return undefined;
  if (type === "generalSeriesModule") return { studyInstanceUID: i.study, seriesInstanceUID: i.series };
  if (type !== "imagePlaneModule") return undefined;
  return {
    frameOfReferenceUID: i.frameOfRef, imageOrientationPatient: [1, 0, 0, 0, 1, 0], rowCosines: [1, 0, 0], columnCosines: [0, 1, 0],
    imagePositionPatient: [0, 0, i.z], rowPixelSpacing: 1, columnPixelSpacing: 1, rows: 4, columns: 4,
  };
};

interface Body {
  studyInstanceUid: string;
  seriesInstanceUid: string;
  frameOfReferenceUID: string;
  rois: { number: number; contours: { sopInstanceUid: string; seriesInstanceUid?: string; points: number[] }[] }[];
}
let bodies: Body[];

function addRect(uid: string, img: Img): string {
  const points = [[1, 1, img.z], [3, 1, img.z], [1, 3, img.z], [3, 3, img.z]];
  csAnnotation.state.getAnnotationManager().addAnnotation({
    annotationUID: uid,
    metadata: { toolName: "RectangleROI", referencedImageId: idOf(img), FrameOfReferenceUID: img.frameOfRef },
    data: { handles: { points } },
  } as never, img.frameOfRef);
  return uid;
}

function addMask(segmentationId: string, img: Img): string {
  const data = new Uint8Array(16);
  data[5] = 1;
  const lmId = `lm:${segmentationId}`;
  const real = cache.getImage.bind(cache);
  vi.spyOn(cache, "getImage").mockImplementation(((id: string) => (id === lmId
    ? { imageId: lmId, referencedImageId: idOf(img), rows: 4, columns: 4, voxelManager: { getScalarDataLength: () => 16, getAtIndex: (i: number) => data[i] } }
    : real(id))) as never);
  csSeg.addSegmentations([{ segmentationId, representation: { type: csToolsEnums.SegmentationRepresentations.Labelmap, data: { imageIds: [lmId] } as never } }]);
  return segmentationId;
}

/** 要求の中の全輪郭について、書かれる参照先が、その画像の本当のシリーズ・基準座標系と同じか。 */
function expectTrueReferences(): void {
  let n = 0;
  for (const b of bodies) {
    for (const c of b.rois.flatMap((r) => r.contours)) {
      const img = bySop.get(c.sopInstanceUid)!;
      expect([c.sopInstanceUid, b.studyInstanceUid, c.seriesInstanceUid ?? b.seriesInstanceUid, b.frameOfReferenceUID])
        .toEqual([img.sop, img.study, img.series, img.frameOfRef]);
      expect(c.points[2]).toBe(img.z);
      n++;
    }
  }
  expect(n).toBeGreaterThan(0);
}

beforeEach(() => {
  bodies = [];
  metaData.addProvider(provider, 10000);
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)) as Body);
    return new Response(JSON.stringify({ seriesInstanceUid: `new${bodies.length}`, sopInstanceUid: "x" }), { status: 200, headers: { "Content-Type": "application/json" } });
  }));
});
afterEach(() => {
  csAnnotation.state.removeAllAnnotations();
  csSeg.state.removeAllSegmentations?.();
  metaData.removeProvider(provider);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("複数シリーズの ROI の RTSTRUCT 書き出し", () => {
  it("対照: 1 シリーズだけなら 1 件の要求で、参照先はそのシリーズ", async () => {
    await exportRoisAsRtStruct([addRect("a", IMAGES[0])]);
    expect(bodies).toHaveLength(1);
    expectTrueReferences();
  });

  it("同じ基準座標系の別シリーズの形の ROI は、それぞれのシリーズを指す", async () => {
    await exportRoisAsRtStruct([addRect("a", IMAGES[0]), addRect("b", IMAGES[1])]);
    expect(bodies).toHaveLength(1);
    expect(bodies[0].rois.map((r) => r.number)).toEqual([1, 2]);
    expectTrueReferences();
  });

  it("別シリーズの塗りの ROI も、そのシリーズを指す", async () => {
    await exportRoisAsRtStruct([addRect("a", IMAGES[0])], [{ maskId: addMask("m", IMAGES[1]) }]);
    expect(bodies.flatMap((b) => b.rois)).toHaveLength(2);
    expectTrueReferences();
  });

  it("基準座標系が違う ROI は、先頭の ROI の基準座標系に入れず、別のファイルにする", async () => {
    await exportRoisAsRtStruct([addRect("a", IMAGES[0]), addRect("c", IMAGES[2])]);
    expectTrueReferences();
    expect(bodies.map((b) => b.frameOfReferenceUID)).toEqual(["F1", "F2"]);
  });
});
