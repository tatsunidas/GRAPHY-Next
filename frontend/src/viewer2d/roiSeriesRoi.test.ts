/*
 * 注釈の ROI を患者座標の多角形にして表の計算へ渡すと、画像の上の ROI 統計と同じ画素を拾うことを見る。
 * Cornerstone（注釈の置き場と画像の幾何）だけ偽物。多角形の作り方と統計は本物。
 */
import { describe, expect, it, vi } from "vitest";

const plane = {
  imagePositionPatient: [-10, -20, 30],
  rowCosines: [1, 0, 0],
  columnCosines: [0, 1, 0],
  imageOrientationPatient: [1, 0, 0, 0, 1, 0],
  columnPixelSpacing: 2,
  rowPixelSpacing: 2,
  pixelSpacing: [2, 2],
  frameOfReferenceUID: "1.2.3",
};
const annotations: Record<string, unknown> = {};
vi.mock("@cornerstonejs/core", () => ({
  cache: { getImage: () => undefined },
  metaData: {
    get: (type: string) => (type === "imagePlaneModule" ? plane : type === "generalSeriesModule" ? { seriesInstanceUID: "9.9" } : undefined),
  },
}));
vi.mock("@cornerstonejs/tools", () => ({ annotation: { state: { getAnnotation: (uid: string) => annotations[uid] } } }));

// 画素 (col,row) の中心の世界座標は (-10 + 2col, -20 + 2row, 30)。左上 2〜5 列・3〜4 行を囲む四角。
const corner = (col: number, row: number) => [-10 + 2 * col, -20 + 2 * row, 30];
const rect = { metadata: { toolName: "RectangleROI", referencedImageId: "img" }, data: { handles: { points: [corner(1.6, 2.6), corner(5.4, 2.6), corner(1.6, 4.4), corner(5.4, 4.4)] } } };

describe("readRoiSources", () => {
  it("四角の ROI を患者座標の多角形にする。当てた値は、囲んだ画素だけの平均", async () => {
    annotations.a = rect;
    annotations.line = { metadata: { toolName: "Length", referencedImageId: "img" }, data: { handles: { points: [corner(0, 0), corner(1, 1)] } } };
    const { readRoiSources } = await import("./roiSeriesRoi");
    const { measureRoisInVolume } = await import("../viewer/roiSeriesTable");
    const [roi, line] = readRoiSources(["a", "line", "missing"]);
    expect(roi.problem).toBeNull();
    expect(roi.seriesUid).toBe("9.9");
    expect(roi.frameOfReferenceUid).toBe("1.2.3");
    expect(roi.verticesLps.every((p) => p[2] === 30)).toBe(true);
    expect(roi.areaMm2).toBeCloseTo(3.8 * 2 * (1.8 * 2), 6);
    expect(line.problem).toBe("not-area");

    // 値 = 行 * 100 + 列。2 枚目のスライス（z = 30）だけを測る。
    const data = new Float32Array(8 * 8 * 2);
    for (let row = 0; row < 8; row++) for (let col = 0; col < 8; col++) data[64 + row * 8 + col] = row * 100 + col;
    const volume = {
      data,
      dims: [8, 8, 2] as [number, number, number],
      indexToWorld: [2, 0, 0, -10, 0, 2, 0, -20, 0, 0, 5, 25, 0, 0, 0, 1],
      worldToIndex: [0.5, 0, 0, 5, 0, 0.5, 0, 10, 0, 0, 0.2, -5, 0, 0, 0, 1],
      frameOfReferenceUid: "1.2.3",
      modality: "CT",
      unit: "HU",
      seriesUid: "9.9",
      studyUid: "8",
    };
    const [cellRow] = measureRoisInVolume(volume, { frameOfReferenceUid: "1.2.3", rois: [{ name: "r", shape: "polygon", verticesLps: roi.verticesLps }] }, 0);
    expect(cellRow.stats?.n).toBe(8); // 列 2..5 × 行 3..4
    expect(cellRow.stats?.mean).toBe(353.5);
    expect(cellRow.sliceOffsetMm).toBeCloseTo(0, 9);
  });
});
