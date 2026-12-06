/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// ROI 名の表示（名前のみ・ROI 名を表示）が、ROI 脇の枠（graphyGetTextLines）と右下の一覧に効くことの検査。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ANN = { uid: "ann-1", data: { handles: { points: [[0, 0, 0], [10, 10, 0]] } } };
const STATS = {
  roiUid: "ann-1",
  tool: "RectangleROI",
  imageId: "img",
  geometry: { kind: "area", areaMm2: 12.4, areaPx2: 50, perimeterMm: 14, perimeterPx: 28, sampleCount: 5, spatiallyCalibrated: true },
  values: { n: 5, mean: 43.2, sd: 11.8, min: 1, max: 9, median: 4, sum: 20, p5: 1, p95: 9, skewness: 0, kurtosis: 0, entropy: 1, unit: "HU" },
  computedAt: 0,
  warnings: [],
};

vi.mock("./roiStatsStore", () => ({
  getRoiStatsByData: (d: unknown) => (d === ANN.data ? STATS : undefined),
  getRoiUidByData: (d: unknown) => (d === ANN.data ? ANN.uid : undefined),
  getRoiStats: (uid: string) => (uid === ANN.uid ? STATS : undefined),
  scheduleRoiStatsSweep: () => undefined,
  subscribeRoiStats: () => () => undefined,
}));
vi.mock("../settings/settingsApi", () => ({ saveSettings: vi.fn(() => Promise.resolve({})) }));
vi.mock("@cornerstonejs/tools", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@cornerstonejs/tools")>();
  return {
    ...actual,
    annotation: {
      ...actual.annotation,
      state: { getAllAnnotations: () => [{ annotationUID: ANN.uid, metadata: { referencedImageId: "img" }, data: ANN.data }] },
      selection: { getAnnotationsSelected: () => [] },
      visibility: { isAnnotationVisible: () => true },
    },
  };
});

import { graphyGetTextLines } from "./roiStatsTextBox";
import { buildRoiStatsCornerRows } from "./roiStatsCorner";
import { DEFAULT_ROI_STATS_DISPLAY, setRoiStatsDisplay } from "./roiStatsDisplay";
import { deleteRoiMaskMeta, setRoiMaskMeta } from "./roiMaskStore";

const t = ((k: string) => k) as never;

beforeEach(() => {
  setRoiMaskMeta(ANN.uid, { label: "肝右葉" });
});
afterEach(() => {
  deleteRoiMaskMeta(ANN.uid);
  setRoiStatsDisplay({ ...DEFAULT_ROI_STATS_DISPLAY });
});

describe("ROI 脇の枠", () => {
  it("既定: 名前は出さず、数値は出る（今までと同じ）", () => {
    const lines = graphyGetTextLines(ANN.data);
    expect(lines.length).toBeGreaterThan(0);
    expect(lines).not.toContain("肝右葉");
  });

  it("ROI 名を表示: 先頭行が名前で、数値の行も残る", () => {
    setRoiStatsDisplay({ showName: true });
    const lines = graphyGetTextLines(ANN.data);
    expect(lines[0]).toBe("肝右葉");
    expect(lines.length).toBeGreaterThan(1);
  });

  it("名前のみ: 名前の 1 行だけ（数値の行は 0）", () => {
    setRoiStatsDisplay({ detail: "nameOnly" });
    expect(graphyGetTextLines(ANN.data)).toEqual(["肝右葉"]);
  });

  it("名前のみ: 名前が空なら枠を出さない。名前を直すと次の描画で変わる", () => {
    setRoiStatsDisplay({ detail: "nameOnly" });
    setRoiMaskMeta(ANN.uid, { label: "" });
    expect(graphyGetTextLines(ANN.data)).toEqual([]);
    setRoiMaskMeta(ANN.uid, { label: "肝左葉" });
    expect(graphyGetTextLines(ANN.data)).toEqual(["肝左葉"]);
  });

  it("名前のみ＋右下一覧（corner）のときは ROI 脇に出さない（既存の挙動を保つ）", () => {
    setRoiStatsDisplay({ detail: "nameOnly", placement: "corner" });
    expect(graphyGetTextLines(ANN.data)).toEqual([]);
  });
});

describe("右下の一覧", () => {
  const rows = () => buildRoiStatsCornerRows({ worldToCanvas: (w) => [w[0], w[1]] }, "img", t);

  it("要約: 名前と数値の要約が両方ある（負例の土台）", () => {
    const [r] = rows();
    expect(r.label).toBe("肝右葉");
    expect(r.summary).not.toBe("");
  });

  it("名前のみ: 名前は残り、要約（数値）は空", () => {
    setRoiStatsDisplay({ detail: "nameOnly" });
    const [r] = rows();
    expect(r.label).toBe("肝右葉");
    expect(r.summary).toBe("");
  });
});
