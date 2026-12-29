import { describe, expect, it, vi } from "vitest";

vi.mock("@cornerstonejs/core", () => ({ imageLoader: {}, metaData: { get: () => undefined }, utilities: {} }));

import { buildGspsBody, buildVolumeSeriesBody } from "./pluginSaveGridCore";
import type { PluginAnnotationStateRequest, PluginVolumeSeriesRequest } from "./pluginTypes";

const request = (patch: Partial<PluginVolumeSeriesRequest> = {}): PluginVolumeSeriesRequest => ({
  reference: { studyUid: "st", seriesUid: "se" },
  grid: { dims: [2, 1, 2], spacing: [0.5, 1.5, 2.5], ipp: [10, 20, 30], iop: [0, 1, 0, -1, 0, 0], sliceStep: [0, 0, 2.5] },
  data: new Float32Array([1, 2, 3, 4]),
  seriesDescription: "x",
  ...patch,
});
const floats = (b64: string) => new Float32Array(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer);
const errorOf = (patch: Partial<PluginVolumeSeriesRequest>, source: string | null = "CT") => {
  const r = buildVolumeSeriesBody(request(patch), source);
  return r.ok ? null : r.error;
};

describe("新しい格子の保存の要求", () => {
  it("格子をそのまま DICOM の向き・位置・間隔にする", () => {
    const r = buildVolumeSeriesBody(request(), "CT");
    if (!r.ok) throw new Error(r.error);
    const s = r.body.series;
    expect([s.rows, s.columns, s.pixelSpacing, s.spacingBetweenSlices]).toEqual([1, 2, [1.5, 0.5], 2.5]);
    expect(s.frames.map((f) => f.imagePositionPatient)).toEqual([[10, 20, 30], [10, 20, 32.5]]);
    expect([r.modality, s.studyInstanceUid, s.rescaleSlope]).toEqual(["CT", "st", 1]);
  });

  it("Parametric Map は実数と NaN をそのまま送る", () => {
    const r = buildVolumeSeriesBody(
      request({ data: new Float32Array([0.25, NaN, 1e-7, 1]), parametricMap: { label: "P", explanation: "p", unitCode: "1", unitMeaning: "p" } }),
      "PT",
    );
    if (!r.ok) throw new Error(r.error);
    expect(r.modality).toBe("OT");
    expect([...floats(r.body.series.frames[0].pixels)]).toEqual([0.25, NaN]);
    expect(floats(r.body.series.frames[1].pixels)[0]).toBe(Math.fround(1e-7));
  });

  it("通らない要求は理由つきで断る", () => {
    expect(errorOf({})).toBeNull();
    const g = request().grid;
    expect(errorOf({ grid: { ...g, iop: [1, 0, 0, 1, 0, 0] } })).toMatch(/orthogonal/);
    expect(errorOf({ grid: { ...g, iop: [2, 0, 0, 0, 1, 0] } })).toMatch(/orthogonal/);
    expect(errorOf({ grid: { ...g, spacing: [0, 1, 1] } })).toMatch(/positive/);
    expect(errorOf({ grid: { ...g, sliceStep: [1, 0, 0] } })).toBeTruthy();
    expect(errorOf({ grid: { ...g, sliceStep: [0, 0, 0] } })).toMatch(/sliceStep/);
    expect(errorOf({ data: new Float32Array(3) })).toMatch(/data must/);
    expect(errorOf({ data: new Float32Array([1, NaN, 3, 4]) })).toMatch(/background/);
    expect(errorOf({ data: new Float32Array([1, NaN, 3, 4]), background: 0 })).toBeNull();
    expect(errorOf({ modality: "PT", unit: "BQML" }, "CT")).toMatch(/PT or NM reference/);
    expect(errorOf({}, "PT")).toMatch(/unit is required/);
    expect(errorOf({ reference: undefined }, null)).toMatch(/modality is required/);
    expect(errorOf({ reference: undefined, modality: "PT", unit: "BQML" }, null)).toMatch(/PT needs/);
    expect(errorOf({ reference: undefined, modality: "OT" }, null)).toBeNull();
    expect(errorOf({ seriesDescription: " " })).toMatch(/seriesDescription/);
  });

  it("PET の単位の綴りは Units に揃える", () => {
    const r = buildVolumeSeriesBody(request({ unit: "Bq/ml" }), "PT");
    expect(r.ok && r.body.series.rescaleType).toBe("BQML");
  });
});

describe("図形と文字の保存の要求", () => {
  const sops = new Set(["a", "b"]);
  const gsps = (items: PluginAnnotationStateRequest["items"]) => buildGspsBody({ reference: { studyUid: "st", seriesUid: "se" }, items }, sops);

  it("枠は閉じた折れ線、矢印は軸と矢じり、文字は位置つき", () => {
    const r = gsps([
      { sopInstanceUid: "a", type: "box", from: [1, 2], to: [5, 7] },
      { sopInstanceUid: "b", type: "arrow", from: [0, 10], to: [20, 10] },
      { sopInstanceUid: "a", type: "text", at: [3, 4], text: "所見" },
    ]);
    if (!r.ok) throw new Error(r.error);
    expect(r.body.graphics[0].points).toEqual([1, 2, 5, 2, 5, 7, 1, 7, 1, 2]);
    expect(r.body.graphics[1].points).toEqual([0, 10, 20, 10]);
    const [hx0, hy0, tx, ty, hx1, hy1] = r.body.graphics[2].points;
    expect([tx, ty]).toEqual([20, 10]);
    expect(Math.hypot(hx0 - 20, hy0 - 10)).toBeCloseTo(4);
    expect(hx0).toBeLessThan(20);
    expect(hx1).toBeCloseTo(hx0);
    expect(hy0 - 10).toBeCloseTo(10 - hy1);
    expect(r.body.texts).toEqual([{ sopInstanceUid: "a", frameNumber: null, text: "所見", anchorX: 3, anchorY: 4 }]);
    expect([r.shapes, r.images]).toEqual([2, 2]);
  });

  it("参照に無い画像・面積の無い枠・空の文字は断る", () => {
    for (const items of [
      [],
      [{ sopInstanceUid: "other", type: "point", at: [1, 1] }],
      [{ sopInstanceUid: "a", type: "box", from: [1, 2], to: [1, 7] }],
      [{ sopInstanceUid: "a", type: "arrow", from: [1, 2], to: [1, 2] }],
      [{ sopInstanceUid: "a", type: "text", at: [1, 1], text: " " }],
      [{ sopInstanceUid: "a", type: "polyline", points: [[1, 1]] }],
      [{ sopInstanceUid: "a", frameNumber: 0, type: "point", at: [1, 1] }],
      [{ sopInstanceUid: "a", type: "point", at: [NaN, 1] }],
    ] as PluginAnnotationStateRequest["items"][]) {
      expect(gsps(items).ok, JSON.stringify(items)).toBe(false);
    }
  });
});
