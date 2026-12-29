import { describe, expect, it } from "vitest";
import { contourMetrics2D } from "./contourMetrics";
import {
  defaultRowDir, fitPlane, footOnPlane, measureGeometry, mergeGeometry, planeAngleDeg, planeFromPointNormal, planeFromPoints,
  pointToPlane, polylineLengthMm, samplePolyline, sameSpace, sanitizeGeometry, signedDistanceMm, toPlane2D,
  type LpsPoint, type PatientGeometry,
} from "./patientGeometry";
import { buildSaveFile, mergeSaveFiles, parseSaveFile } from "./roiPersistence";

const near = (a: number, b: number, rel = 1e-9) => expect(Math.abs(a - b)).toBeLessThanOrEqual(rel * Math.max(1, Math.abs(b)));
const must = <T extends { ok: boolean }>(r: T) => {
  expect(r.ok).toBe(true);
  return r as Extract<T, { ok: true }>;
};
const space = { frameOfReferenceUid: "1.2.3", studyUid: "1.1", seriesUid: "1.1.1" };
const base = { label: null, space, provenance: { source: "user" as const }, review: "user" as const };
const square: LpsPoint[] = [[0, 0, 7], [10, 0, 7], [10, 10, 7], [0, 10, 7]];

describe("planes and distances", () => {
  it("builds a plane from 3 points; the normal follows the point order", () => {
    const { plane } = must(planeFromPoints([0, 0, 10], [10, 0, 10], [0, 10, 10], 1));
    expect(plane.normal).toEqual([0, 0, 1]);
    near(signedDistanceMm([5, 5, 25], plane), 15);
    const flipped = must(planeFromPoints([0, 0, 10], [0, 10, 10], [10, 0, 10], 1)).plane;
    near(signedDistanceMm([5, 5, 25], flipped), -15);
    expect(footOnPlane([5, 5, 25], plane)).toEqual([5, 5, 10]);
    const tilted = must(planeFromPointNormal([0, 0, 0], [1, 1, 1])).plane;
    near(signedDistanceMm([1, 1, 1], tilted), Math.sqrt(3));
  });

  it("rejects points that are collinear at the image resolution", () => {
    expect(planeFromPoints([0, 0, 0], [10, 0, 0], [20, 0, 0], 0.5)).toEqual({ ok: false, error: "collinear" });
    expect(planeFromPoints([0, 0, 0], [10, 0, 0], [5, 0.49, 0], 0.5).ok).toBe(false);
    expect(planeFromPoints([0, 0, 0], [10, 0, 0], [5, 0.5, 0], 0.5).ok).toBe(true);
    expect(planeFromPoints([0, 0, 0], [NaN, 0, 0], [0, 1, 0], 0.5)).toEqual({ ok: false, error: "not-finite" });
  });

  it("rejects a zero normal and a row direction that is not in the plane", () => {
    expect(planeFromPointNormal([0, 0, 0], [0, 0, 0])).toEqual({ ok: false, error: "zero-normal" });
    expect(planeFromPointNormal([0, 0, 0], [0, 0, 1], [1, 0, 0.01])).toEqual({ ok: false, error: "row-not-orthogonal" });
  });

  it("picks a row direction matching the standard views", () => {
    expect(defaultRowDir([0, 0, 1])).toEqual([1, 0, 0]);
    expect(defaultRowDir([1, 0, 0])).toEqual([0, 1, 0]);
    expect(defaultRowDir([0, 1, 0])).toEqual([1, 0, 0]);
  });

  it("measures the angle between planes, also when nearly parallel", () => {
    const a = must(planeFromPointNormal([0, 0, 0], [0, 0, 1])).plane;
    near(planeAngleDeg(a, must(planeFromPointNormal([0, 0, 0], [0, 1, 1])).plane), 45);
    near(planeAngleDeg(a, a), 0);
    near(planeAngleDeg(a, must(planeFromPointNormal([0, 0, 0], [0, 0, -1])).plane), 0);
  });

  it("only measures between objects in the same space", () => {
    const point: PatientGeometry = { ...base, id: "p", kind: "point", point: [0, 0, 5] };
    const plane: PatientGeometry = { ...base, id: "q", kind: "plane", plane: { origin: [0, 0, 0], normal: [0, 0, 1] } };
    expect(pointToPlane(point, plane)).toEqual({ ok: true, distanceMm: 5, foot: [0, 0, 0] });
    const other = { ...plane, space: { ...space, frameOfReferenceUid: "9.9" } };
    expect(pointToPlane(point, other)).toEqual({ ok: false, error: "different-space" });
    const none = { ...space, frameOfReferenceUid: null };
    expect(sameSpace(none, none)).toBe(true);
    expect(sameSpace(none, { ...none, seriesUid: "2" })).toBe(false);
    expect(sameSpace(none, space)).toBe(false);
  });
});

describe("curves and contours", () => {
  it("measures length, area and perimeter", () => {
    near(polylineLengthMm([[0, 0, 0], [3, 4, 0], [3, 4, 12]], false), 17);
    const g: PatientGeometry = { ...base, id: "c", kind: "contour", curve: { points: square, closed: true, interpolation: "linear" } };
    const m = measureGeometry(g);
    near(m.areaMm2!, 100);
    near(m.lengthMm!, 40);
    near(m.planarityRmsMm!, 0);
  });

  it("reports no area for an open curve", () => {
    const g: PatientGeometry = { ...base, id: "c", kind: "curve", curve: { points: square, closed: false, interpolation: "linear" } };
    const m = measureGeometry(g);
    near(m.lengthMm!, 30);
    expect(m.areaMm2).toBeUndefined();
    expect(m.contour).toBeUndefined();
  });

  it("measures the same contour on a tilted plane", () => {
    const u: LpsPoint = [1 / Math.SQRT2, 1 / Math.SQRT2, 0];
    const v: LpsPoint = [-1 / Math.sqrt(6), 1 / Math.sqrt(6), 2 / Math.sqrt(6)];
    const at = (a: number, b: number): LpsPoint => [100 + a * u[0] + b * v[0], -50 + a * u[1] + b * v[1], 30 + a * u[2] + b * v[2]];
    const g: PatientGeometry = { ...base, id: "c", kind: "contour", curve: { points: [at(0, 0), at(30, 0), at(30, 20), at(0, 20)], closed: true, interpolation: "linear" } };
    const c = measureGeometry(g).contour!;
    near(c.areaMm2!, 600);
    near(c.perimeterMm, 100);
    near(c.maxDiameterMm, Math.sqrt(1300));
    near(c.minWidthMm, 20);
  });

  it("samples a closed spline through the control points and wraps around", () => {
    const circle = Array.from({ length: 16 }, (_, i): LpsPoint => [10 * Math.cos((i * Math.PI) / 8), 10 * Math.sin((i * Math.PI) / 8), 0]);
    const line = samplePolyline({ points: circle, closed: true, interpolation: "catmullRom" });
    expect(line).toHaveLength(320);
    near(line[0][0], 10);
    near(line[20 * 4][1], 10);
    near(polylineLengthMm(line, true), 2 * Math.PI * 10, 1e-3);
  });

  it("fits a plane, oriented by the winding", () => {
    const fit = must(fitPlane(square));
    near(fit.plane.normal[2], 1);
    near(must(fitPlane([...square].reverse())).plane.normal[2], -1);
    near(fit.rmsMm, 0);
    expect(fitPlane([[0, 0, 0], [1, 1, 1], [2, 2, 2]])).toEqual({ ok: false, error: "collinear" });
    expect(toPlane2D([[3, 4, 9]], { origin: [0, 0, 0], normal: [0, 0, 1] })).toEqual([[3, 4]]);
  });
});

describe("contour metrics", () => {
  const rect: [number, number][] = [[0, 0], [30, 0], [30, 20], [0, 20]];

  it("matches the analytic values for a rectangle", () => {
    const c = must(contourMetrics2D(rect));
    near(c.areaMm2!, 600);
    near(c.perimeterMm, 100);
    near(c.maxDiameterMm, Math.sqrt(1300));
    near(c.minWidthMm, 20);
    near(c.areaDiameterMm!, 2 * Math.sqrt(600 / Math.PI));
    near(c.perimeterDiameterMm, 100 / Math.PI);
    near(c.minWidthToMaxRatio, 20 / Math.sqrt(1300));
  });

  it("matches the analytic values for an elliptic polygon, from anisotropic pixels too", () => {
    const mm = Array.from({ length: 360 }, (_, i): [number, number] => [15 * Math.cos((i * Math.PI) / 180), 10 * Math.sin((i * Math.PI) / 180)]);
    const viaPixels = mm.map(([x, y]): [number, number] => [(x / 0.5) * 0.5, (y / 1.0) * 1.0]);
    for (const c of [must(contourMetrics2D(mm)), must(contourMetrics2D(viaPixels))]) {
      near(c.maxDiameterMm, 30);
      near(c.minWidthMm, 20, 1e-4);
      near(c.areaMm2!, 180 * 15 * 10 * Math.sin(Math.PI / 180));
    }
  });

  it("gives no area for a self-intersecting contour, and nothing below 3 points", () => {
    const bow = must(contourMetrics2D([[0, 0], [10, 10], [10, 0], [0, 10]]));
    expect(bow.selfIntersecting).toBe(true);
    expect(bow.areaMm2).toBeNull();
    expect(bow.areaDiameterMm).toBeNull();
    expect(contourMetrics2D([[0, 0], [1, 1]])).toEqual({ ok: false, error: "too-few-points" });
    expect(contourMetrics2D([[0, 0], [1, 1], [2, 2]])).toEqual({ ok: false, error: "degenerate" });
  });
});

describe("saving", () => {
  const point: PatientGeometry = { ...base, id: "p1", kind: "point", point: [1.25, -2.5, 3.0000000001], updatedAt: "2026-01-01T00:00:00Z" };
  const plane: PatientGeometry = { ...base, id: "p2", kind: "plane", plane: { origin: [0, 0, 0], normal: [0, 0, 1], rowDir: [1, 0, 0] } };
  const save = (geometry: PatientGeometry[], deleted: { roiUid: string; at: string }[] = []) =>
    JSON.stringify(buildSaveFile([], deleted, "t", [], [], [], geometry));

  it("round-trips the coordinates exactly and omits the key when unused", () => {
    expect(parseSaveFile(save([point, plane])).geometry).toEqual([point, plane]);
    expect(save([])).not.toContain("geometry");
  });

  it("keeps objects added by two windows and does not revive a deleted one", () => {
    const merged = mergeSaveFiles(parseSaveFile(save([point])), parseSaveFile(save([plane])));
    expect(merged.geometry.map((g) => g.id)).toEqual(["p1", "p2"]);
    const gone = mergeSaveFiles(parseSaveFile(save([point, plane])), parseSaveFile(save([], [{ roiUid: "p1", at: "2026-01-02T00:00:00Z" }])));
    expect(gone.geometry.map((g) => g.id)).toEqual(["p2"]);
    expect(mergeGeometry([{ ...point, label: "new", updatedAt: "2027" }], [point], new Set())[0].label).toBe("new");
  });

  it("drops only the broken entries", () => {
    const bad = [{ ...point, id: "x", point: [1, 2, null] }, { ...plane, id: "y", plane: { origin: [0, 0, 0], normal: [0, 0, 0] } }, { ...point, id: "z", space: null }];
    const json = JSON.stringify({ schema: 1, rois: [], geometry: [...bad, point] });
    expect(parseSaveFile(json).geometry).toEqual([point]);
    expect(sanitizeGeometry(null)).toBeNull();
  });
});
