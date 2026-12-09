// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const { loadImageToCanvas, fetchInstances } = vi.hoisted(() => ({
  loadImageToCanvas: vi.fn(async (_a: { imageId: string }) => undefined),
  fetchInstances: vi.fn(),
}));
vi.mock("@cornerstonejs/core", () => ({ utilities: { loadImageToCanvas } }));
vi.mock("../viewer/cornerstoneSetup", () => ({ ensureCornerstoneInitialized: async () => undefined }));
vi.mock("../api", () => ({ fetchInstances }));

import { SeriesThumb } from "./SeriesThumb";
import { resetThumbCacheForTest } from "./seriesThumbModel";
import type { Series } from "../api";

const CT = "1.2.840.10008.5.1.4.1.1.2";
const SR = "1.2.840.10008.5.1.4.1.1.88.11";
const mk = (uid: string, modality: string, sop: string): Series => ({
  seriesInstanceUid: uid, modality, seriesNumber: 1, seriesDescription: "d", sopClassUid: sop, numberOfInstances: 3,
});

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  resetThumbCacheForTest();
  loadImageToCanvas.mockClear();
  fetchInstances.mockReset();
  fetchInstances.mockResolvedValue([
    { sopInstanceUid: "a", instanceNumber: 1, sopClassUid: CT, transferSyntaxUid: null },
    { sopInstanceUid: "b", instanceNumber: 2, sopClassUid: CT, transferSyntaxUid: null },
    { sopInstanceUid: "c", instanceNumber: 3, sopClassUid: CT, transferSyntaxUid: null },
  ]);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const flush = async () => {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
};
const render = async (el: React.ReactElement) => {
  await act(async () => root.render(el));
  await flush();
};
const thumb = () => host.querySelector('[data-testid="series-thumb"]') as HTMLElement;

describe("SeriesThumb", () => {
  it("画像シリーズ: 中央のインスタンス b を描く。状態ごとに枠と印が変わる", async () => {
    const s = mk("S1", "CT", CT);
    await render(<SeriesThumb mode="standalone" studyUid="ST" series={s} loaded={false} focused={false} />);
    expect(loadImageToCanvas).toHaveBeenCalledTimes(1);
    expect(loadImageToCanvas.mock.calls[0][0].imageId).toContain("/instances/b");
    expect(thumb().dataset.state).toBe("idle");
    expect(thumb().dataset.phase).toBe("drawn");
    expect(host.querySelector('[data-testid="series-thumb-mark"]')).toBeNull();

    await render(<SeriesThumb mode="standalone" studyUid="ST" series={s} loaded focused={false} />);
    expect(thumb().dataset.state).toBe("shown");
    expect(host.querySelector('[data-testid="series-thumb-mark"]')!.textContent).toBe("✓");
    await render(<SeriesThumb mode="standalone" studyUid="ST" series={s} loaded focused />);
    expect(thumb().dataset.state).toBe("active");
    expect(host.querySelector('[data-testid="series-thumb-mark"]')!.textContent).toBe("●");
    expect(loadImageToCanvas).toHaveBeenCalledTimes(1); // 状態が変わっても描き直さない
  });

  it("SR は通信も描画もせず記号カード（破線）", async () => {
    await render(<SeriesThumb mode="standalone" studyUid="ST" series={mk("S2", "SR", SR)} loaded={false} focused={false} />);
    expect(fetchInstances).not.toHaveBeenCalled();
    expect(loadImageToCanvas).not.toHaveBeenCalled();
    expect(thumb().dataset.state).toBe("nonImage");
    expect(host.querySelector('[data-testid="series-thumb-glyph"]')!.textContent).toBe("SR");
    expect(host.querySelector("canvas")).toBeNull();
  });

  it("描画に失敗したら赤いエラーではなく記号カード", async () => {
    loadImageToCanvas.mockRejectedValueOnce(new Error("x"));
    await render(<SeriesThumb mode="standalone" studyUid="ST" series={mk("S3", "MR", CT)} loaded={false} focused={false} />);
    expect(thumb().dataset.phase).toBe("error");
    expect(host.querySelector('[data-testid="series-thumb-glyph"]')!.textContent).toBe("MR");
  });
});
