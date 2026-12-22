import { beforeEach, describe, expect, it, vi } from "vitest";
import { estimateSegmentBytes } from "./segChunks";

// api.ts の中の呼び出しは関数の差し替えが効かないので、HTTP の入口（httpGet）を差し替える
const http = vi.hoisted(() => ({ headers: vi.fn(), planes: vi.fn(), fetchSeries: vi.fn() }));
vi.mock("../http", async (orig) => ({
  ...(await orig<typeof import("../http")>()),
  httpGet: async (url: string) => {
    if (url.startsWith("/api/dicom/seg/segments")) return http.headers();
    if (url.startsWith("/api/dicom/seg?")) {
      const m = /[&?]segments=([\d,]+)/.exec(url);
      return http.planes(m ? m[1]!.split(",").map(Number) : null);
    }
    if (url.includes("/series")) return http.fetchSeries();
    throw new Error("unexpected url " + url);
  },
}));
const mf = vi.hoisted(() => ({ importMaskFrames: vi.fn() }));
vi.mock("./maskFrames", () => ({ firstBaseViewport: () => ({ id: "vp1" }), importMaskFrames: mf.importMaskFrames }));
vi.mock("./viewerContext", () => ({ getViewerContext: () => ({ studyUid: "S1" }) }));

import { importSegForCurrentView, SEG_CONFIRM_BYTES } from "./segImport";

const seg = (n: number, frameCount: number) => ({ number: n, label: `organ_${n}`, color: null, description: null, frames: [], frameCount });
beforeEach(() => {
  vi.resetAllMocks();
  http.fetchSeries.mockResolvedValue([{ seriesInstanceUid: "SEG1", modality: "SEG", seriesDescription: "[Plugin] whole body" }]);
  mf.importMaskFrames.mockImplementation(async (_vp, chunk) => ({ segmentationId: "x", segmentCount: chunk.segments.length, rejected: { otherSeries: 0, positionMismatch: 0, noPosition: 0, sizeMismatch: 0 } }));
});

describe("importSegForCurrentView（大きな SEG と、失敗の区別）", () => {
  it("全身 SEG（82 セグメント・約 980 MB）は分けて読み、全セグメントを 1 回ずつ取り込む", async () => {
    const heads = Array.from({ length: 82 }, (_, i) => seg(i + 1, 34));
    http.headers.mockResolvedValue({ rows: 512, columns: 512, segments: heads });
    const asked: number[][] = [];
    http.planes.mockImplementation(async (nums: number[]) => (asked.push(nums), { rows: 512, columns: 512, segments: nums.map((n) => seg(n, 34)) }));
    const r = await importSegForCurrentView(undefined, () => true);
    expect(r.failures).toEqual([]);
    expect(r.segments).toBe(82);
    expect(asked.length).toBeGreaterThan(1);
    expect(asked.flat().sort((a, b) => a - b)).toEqual(heads.map((h) => h.number));
    for (const nums of asked) expect(nums.length * estimateSegmentBytes(512, 512, 34)).toBeLessThanOrEqual(128 * 1024 * 1024);
  });

  it("読み込みが失敗したときは、SEG が無いのではなく failures に理由を残す（以前は黙って「該当なし」だった）", async () => {
    http.headers.mockResolvedValue({ rows: 512, columns: 512, segments: [seg(1, 10)] });
    http.planes.mockRejectedValue(new Error("Cannot create a string longer than 0x1fffffe8 characters"));
    const r = await importSegForCurrentView();
    expect(r.hadSeg).toBe(true);
    expect(r.segments).toBe(0);
    expect(r.failures).toHaveLength(1);
    expect(r.failures[0]).toMatchObject({ label: "[Plugin] whole body", tooLarge: false });
  });

  it("1 セグメントだけで上限を超える SEG は tooLarge（大きさつき）として伝える", async () => {
    http.headers.mockResolvedValue({ rows: 512, columns: 512, segments: [seg(1, 5000)] });
    const r = await importSegForCurrentView();
    expect(r.failures[0]!.tooLarge).toBe(true);
    expect(r.failures[0]!.bytes).toBeGreaterThan(1_000_000_000);
    expect(http.planes).not.toHaveBeenCalled();
  });

  it("大きな SEG の確認を断ると、何も読まずに止まる（既定の確認は安全側）", async () => {
    http.headers.mockResolvedValue({ rows: 512, columns: 512, segments: Array.from({ length: 82 }, (_, i) => seg(i + 1, 34)) });
    const confirm = vi.fn((_i: { totalBytes: number }) => false);
    const r = await importSegForCurrentView(undefined, confirm);
    expect(confirm).toHaveBeenCalledOnce();
    expect(confirm.mock.calls[0]![0].totalBytes).toBeGreaterThan(SEG_CONFIRM_BYTES);
    expect(r.cancelled).toBe(true);
    expect(http.planes).not.toHaveBeenCalled();
  });

  it("小さな SEG は確認なしで取り込む", async () => {
    http.headers.mockResolvedValue({ rows: 4, columns: 4, segments: [seg(1, 2)] });
    http.planes.mockResolvedValue({ rows: 4, columns: 4, segments: [seg(1, 2)] });
    const confirm = vi.fn(() => false);
    const r = await importSegForCurrentView(undefined, confirm);
    expect(confirm).not.toHaveBeenCalled();
    expect(r.segments).toBe(1);
  });
});
