import { beforeEach, describe, expect, it, vi } from "vitest";

// 元シリーズの幾何（幅 2・高さ 1・3 スライス）。バックエンドへは出ない。
vi.mock("../api", () => ({
  exportDicomSeg: vi.fn(),
  exportRtDose: vi.fn(),
  fetchSeriesLayout: vi.fn(async () => ({
    imageOrientationPatient: [1, 0, 0, 0, 1, 0],
    nC: 1, nT: 1, imageWidth: 2, imageHeight: 1, pixelSpacingRow: 1, pixelSpacingCol: 1, frameOfReferenceUID: "1.9",
    cells: [0, 1, 2].map((z) => ({ c: 0, t: 0, z, sopInstanceUid: `1.2.${z}` })),
    zSpatial: [0, 1, 2].map((z) => ({ z, imagePositionPatient: [0, 0, z * 5] })),
  })),
}));

import { fetchSeriesLayout } from "../api";
import { prepareSegExport } from "./pluginExportApi";

const producer = { id: "p", name: "P", version: "1" };
const grid = { dims: [2, 1, 3] as [number, number, number], spacing: [1, 1, 5] as [number, number, number], ipp: [0, 0, 0] as [number, number, number], iop: [1, 0, 0, 0, 1, 0], sliceStep: [0, 0, 5] as [number, number, number] };
const ref = { seriesUid: "1.1" };
const mask = (...on: number[]) => { const m = new Uint8Array(6); on.forEach((i) => { m[i] = 1; }); return m; };

describe("prepareSegExport の追跡 ID", () => {
  beforeEach(() => vi.clearAllMocks());

  it("負例: 元シリーズに画素間隔が無ければ断る", async () => {
    const real = vi.mocked(fetchSeriesLayout);
    const base = await real("1.0", "1.1");
    real.mockResolvedValueOnce({ ...base, pixelSpacingRow: 0, pixelSpacingCol: 0 });
    const r = await prepareSegExport("standalone", () => "1.0", { reference: ref, grid, segments: [{ label: "a", data: mask(0) }] }, producer);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/画素間隔/);
  });

  it("前景のあるセグメントが 1 つなら、そのセグメントに trackingId が付く", async () => {
    const r = await prepareSegExport("standalone", () => "1.0", { reference: ref, grid, trackingId: "LES-1", segments: [{ label: "a", data: mask(0) }] }, producer);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.request.segments[0].trackingId).toBe("LES-1");
  });

  it("既定（trackingId なし）は従来どおり、trackingId を送らない", async () => {
    const r = await prepareSegExport("standalone", () => "1.0", { reference: ref, grid, segments: [{ label: "a", data: mask(0) }, { label: "b", data: mask(3) }] }, producer);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.request.segments.every((s) => s.trackingId === undefined)).toBe(true);
  });

  it("負例: 前景のあるセグメントが 2 つのとき、trackingId があれば断る", async () => {
    const r = await prepareSegExport("standalone", () => "1.0", { reference: ref, grid, trackingId: "LES-1", segments: [{ label: "a", data: mask(0) }, { label: "b", data: mask(3) }] }, producer);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/1 つのときだけ/);
  });

  it("前景の無いセグメントは数えない（空 + 1 つなら 1 つとして付く）", async () => {
    const r = await prepareSegExport("standalone", () => "1.0", { reference: ref, grid, trackingId: "LES-1", segments: [{ label: "empty", data: mask() }, { label: "a", data: mask(1) }] }, producer);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.request.segments.map((s) => s.trackingId)).toEqual(["LES-1"]);
  });

  it("ラベルの volume: 付くのは前景のあるラベルだけ", async () => {
    const data = new Uint8Array(6); data[1] = 2;
    const r = await prepareSegExport("standalone", () => "1.0", { reference: ref, grid, trackingId: "LES-1", labels: { data, table: [{ value: 1, label: "x" }, { value: 2, label: "y" }] } }, producer);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.request.labelPlanes?.labels.map((l) => l.trackingId)).toEqual([null, "LES-1"]);
  });

  it("負例: ラベルの volume で前景のあるラベルが 2 つなら断る", async () => {
    const data = new Uint8Array(6); data[0] = 1; data[1] = 2;
    const r = await prepareSegExport("standalone", () => "1.0", { reference: ref, grid, trackingId: "LES-1", labels: { data, table: [{ value: 1, label: "x" }, { value: 2, label: "y" }] } }, producer);
    expect(r.ok).toBe(false);
  });
});
