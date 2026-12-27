// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const { loadImageToCanvas, fetchInstances, fetchSeriesLayout } = vi.hoisted(() => ({
  loadImageToCanvas: vi.fn(async (_a: { imageId: string }) => undefined),
  fetchInstances: vi.fn(),
  fetchSeriesLayout: vi.fn(),
}));
vi.mock("@cornerstonejs/core", () => ({ utilities: { loadImageToCanvas } }));
vi.mock("../viewer/cornerstoneSetup", () => ({ ensureCornerstoneInitialized: async () => undefined }));
vi.mock("../api", () => ({ fetchInstances, fetchSeriesLayout }));
// 階調の指定を持たない画像（従来の描き方）。指定のある画像は viewer/toneThumbnail.test.ts。
vi.mock("../viewer/toneThumbnail", () => ({ drawToneImage: async () => false }));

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
  fetchSeriesLayout.mockReset();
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

  describe("1 インスタンスの多フレーム（レイアウトのセルから、ビューアと同じ規則で画像を指定する）", () => {
    const XA = "1.2.840.10008.5.1.4.1.1.12.1";
    const multi = (modality: string, sop: string): Series => ({ seriesInstanceUid: `S-${modality}`, modality, seriesNumber: 1, seriesDescription: "d", sopClassUid: sop, numberOfInstances: 1, numberOfFrames: 82 });
    const cells = (frame: (t: number) => number | undefined) => Array.from({ length: 82 }, (_, t) => ({ c: 0, z: 0, t, sopInstanceUid: "m1", frame: frame(t) }));
    const first = () => loadImageToCanvas.mock.calls[0][0].imageId;
    beforeEach(() => {
      // 圧縮（JPEG Lossless .70）の多フレーム。backend の `/frames/N/file`（SEG・モザイク・NM 用の切り出し）は圧縮に未対応で 404 になる
      fetchInstances.mockResolvedValue([{ sopInstanceUid: "m1", instanceNumber: 4, sopClassUid: XA, transferSyntaxUid: "1.2.840.10008.1.2.4.70" }]);
    });

    it("XA・US・IVUS シネ（stackAxis=t）は、ビューアと同じ「ファイル内のフレーム指定」（&frame=N、1 起点）で中央のフレームを描く", async () => {
      fetchSeriesLayout.mockResolvedValue({ axes: { stackAxis: "t", loaderFrames: false }, cells: cells((t) => t) });
      await render(<SeriesThumb mode="standalone" studyUid="ST" series={multi("XA", XA)} loaded={false} focused={false} />);
      expect(loadImageToCanvas).toHaveBeenCalledTimes(1);
      expect(first()).toMatch(/\/api\/instances\/m1\/file&frame=42$/); // floor(82/2)=41（0 起点）→ 42（1 起点）
      expect(first()).not.toContain("/frames/");
      expect(thumb().dataset.phase).toBe("drawn");
    });

    it("Enhanced 多フレーム（loaderFrames=true）も同じ", async () => {
      fetchSeriesLayout.mockResolvedValue({ axes: { stackAxis: "z", loaderFrames: true }, cells: cells((t) => t) });
      await render(<SeriesThumb mode="standalone" studyUid="ST" series={multi("MR", "1.2.840.10008.5.1.4.1.1.4.1")} loaded={false} focused={false} />);
      expect(first()).toMatch(/\/file&frame=42$/);
    });

    it("SEG・NM・モザイクなど backend が切り出すもの（stackAxis=z・loaderFrames なし）は、これまでどおり /frames/N/file", async () => {
      fetchSeriesLayout.mockResolvedValue({ axes: { stackAxis: "z" }, cells: cells((t) => t) });
      await render(<SeriesThumb mode="standalone" studyUid="ST" series={multi("SEG", "1.2.840.10008.5.1.4.1.1.66.4")} loaded={false} focused={false} />);
      expect(first()).toMatch(/\/api\/instances\/m1\/frames\/41\/file$/);
    });

    it("専用の展開が無い一般の多フレーム（セルがフレームを持たない）は、ビューアと同じく全体の画像（/file）。圧縮でも 404 にならない", async () => {
      fetchSeriesLayout.mockResolvedValue({ axes: null, cells: [{ c: 0, z: 0, t: 0, sopInstanceUid: "m1", frame: -1 }] });
      await render(<SeriesThumb mode="standalone" studyUid="ST" series={multi("SC", "1.2.840.10008.5.1.4.1.1.7.2")} loaded={false} focused={false} />);
      expect(first()).toMatch(/\/api\/instances\/m1\/file$/);
      expect(first()).not.toContain("/frames/");
    });

    it("レイアウトを取れなくても（失敗）、描画を試みる（従来の指定）。ここで落とさない", async () => {
      fetchSeriesLayout.mockRejectedValue(new Error("500"));
      await render(<SeriesThumb mode="standalone" studyUid="ST" series={multi("XA", XA)} loaded={false} focused={false} />);
      expect(first()).toMatch(/\/frames\/41\/file$/);
    });

    it("多フレームでない（複数インスタンス）シリーズは、レイアウトを取りにいかない", async () => {
      await render(<SeriesThumb mode="standalone" studyUid="ST" series={mk("S9", "CT", CT)} loaded={false} focused={false} />);
      expect(fetchSeriesLayout).not.toHaveBeenCalled();
    });
  });
});
