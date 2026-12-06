// @vitest-environment jsdom
/*
 * ROI 統計ダイアログの DOM 煙テスト。統計の計算は偽物（`computeRoiStatsAsync`）で、点の行の詳細に
 * 患者座標 LPS と画像面の位置が出ること（XA は患者座標が出ず、画像面の位置だけ）を、実際に開いて見る。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Geo = Record<string, unknown>;
let geo: Geo = {};
let calibration: string | undefined;

vi.mock("../viewer/roiStatsStore", () => ({
  computeRoiStatsAsync: vi.fn(async (uid: string) => ({
    roiUid: uid,
    tool: "GraphyPointROI",
    imageId: "wadouri:http://localhost:1/api/instances/sop-a/file",
    spatialCalibration: calibration,
    geometry: { kind: "point", sampleCount: 1, spatiallyCalibrated: true, samplePx: [10, 4], ...geo },
    values: { n: 1, mean: 41, sd: 0, min: 41, max: 41, median: 41, sum: 41, p5: 41, p95: 41, skewness: 0, kurtosis: 0, entropy: 0, unit: "HU" },
    computedAt: 0,
    warnings: [],
  })),
  buildRoiPixelDumpAsync: vi.fn(async () => null),
}));
vi.mock("../viewer/roi3d", () => ({
  computeMaskStatsAsync: vi.fn(async () => null),
  buildMaskVoxelDumpAsync: vi.fn(async () => null),
}));

let host: HTMLDivElement;
let root: Root;

const mount = async () => {
  const { I18nProvider } = await import("../i18n/i18n");
  const { RoiStatsDialog } = await import("./RoiStatsDialog");
  await act(async () => {
    root.render(
      createElement(I18nProvider, null, createElement(RoiStatsDialog, { targets: [{ uid: "p1", tool: "GraphyPointROI" }], initialUid: "p1", onClose: () => {} })),
    );
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
};

beforeEach(() => {
  vi.resetModules();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("RoiStatsDialog: 点の位置", () => {
  it("向き・位置のある画像: 患者座標 LPS と画像面の位置の両方が出る", async () => {
    geo = { positionLps: [-31.2, 14.8, 102.5], planePosMm: [5.25, 1.0625] };
    calibration = undefined;
    await mount();
    const text = host.textContent ?? "";
    expect(text).toContain("(-31.2, 14.8, 102.5) mm");
    expect(text).toContain("(5.25, 1.06) mm");
  });

  it("XA（幾何なし・画素間隔あり）: 患者座標は出ず、画像面の位置だけが校正の種別つきで出る", async () => {
    geo = { planePosMm: [5.25, 1.0625] };
    calibration = "Proj";
    await mount();
    const text = host.textContent ?? "";
    expect(text).toContain("(5.25, 1.06) mm Proj");
    expect(text).not.toContain("102.5");
    expect(text).not.toMatch(/\(-?\d[\d.]*, -?\d[\d.]*, -?\d[\d.]*\) mm/);
  });

  it("画素間隔も幾何も無い: どちらの位置も出さない（mm を作らない）", async () => {
    geo = { spatiallyCalibrated: false };
    calibration = undefined;
    await mount();
    const text = host.textContent ?? "";
    expect(text).not.toContain(" mm)");
    expect(text).not.toMatch(/\(-?\d[\d.]*, -?\d[\d.]*\) mm/);
  });
});
