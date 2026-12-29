/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";
import { appendPoint, buildPlaneShape, buildShape, nextLabel, onSection, shapeRows, signedMm, type NewShapeContext } from "./slicerMeasure";
import { sanitizeGeometry, type LpsPoint } from "../viewer/patientGeometry";
import { sanitizeMeasure3d } from "../viewer/roiMeasure3d";
import { directiveGeometry } from "./slicerDirective";

const section = directiveGeometry([10, 20, 30], [0.48, 0.6, 0.64], [0.8, 0, -0.6]);
const at = (u: number, v: number, h = 0): LpsPoint =>
  [0, 1, 2].map((k) => section.center[k] + section.rowDir[k] * u + section.colDir[k] * v + section.normal[k] * h) as LpsPoint;
const ctx = (id: string, label: string): NewShapeContext => ({
  id, label, now: "2026-01-01T00:00:00.000Z", section,
  space: { frameOfReferenceUid: "f", studyUid: "s", seriesUid: "se" },
});

describe("slicerMeasure", () => {
  it("斜めの断面の上の形は、真の寸法を返し、保存の確認を通る", () => {
    const rect = buildShape("contour", [at(-10, -5), at(10, -5), at(10, 5), at(-10, 5)], ctx("c", "輪郭 1"));
    const angle = buildShape("angle", [at(10, 0), at(0, 0), at(10, 10)], ctx("a", "角度 1"));
    const distance = buildShape("distance", [at(0, 0), at(3, 4)], ctx("d", "距離 1"));
    const point = buildShape("point", [at(1, 2, 7)], ctx("p", "点 1"));
    const plane = buildPlaneShape(ctx("pl", "平面 1"));
    if (!rect || !angle || !distance || !point || !("geometry" in rect) || !("geometry" in angle) || !("measure" in distance) || !("geometry" in point)) {
      throw new Error("not built");
    }
    const geometry = [rect.geometry, angle.geometry, point.geometry, plane];
    for (const g of geometry) expect(sanitizeGeometry(JSON.parse(JSON.stringify(g)))).not.toBeNull();
    expect(sanitizeMeasure3d(JSON.parse(JSON.stringify(distance.measure)))?.drawnOn).toEqual(distance.measure.drawnOn);
    const rows = shapeRows(geometry, [distance.measure], plane.plane!);
    expect(rows.map((r) => r.value)).toEqual(["200.0 mm²", "45.0°", "+7.0 mm", "—", "5.0 mm"]);
    expect(shapeRows([point.geometry], [], null)[0].value).toBe("—");
  });

  it("丸めて 0 の高さに符号を付けない", () => {
    expect([signedMm(-0.001), signedMm(0), signedMm(-1.25), signedMm(2)]).toEqual(["0.0 mm", "0.0 mm", "−1.3 mm", "+2.0 mm"]);
  });

  it("点数が足りなければ作らない", () => {
    expect(buildShape("contour", [at(0, 0), at(1, 1)], ctx("x", "x"))).toBeNull();
    expect(buildShape("angle", [at(0, 0), at(1, 1)], ctx("x", "x"))).toBeNull();
  });

  it("断面の上かどうか", () => {
    expect(onSection([at(1, 1), at(5, -2)], section, 0.1)).toBe(true);
    expect(onSection([at(1, 1), at(5, -2, 0.5)], section, 0.1)).toBe(false);
    expect(onSection([], section, 0.1)).toBe(false);
  });

  it("直前と同じ場所の点は足さない・名前は重ならない", () => {
    expect(appendPoint([at(0, 0)], at(0.01, 0), 0.5)).toHaveLength(1);
    expect(appendPoint([at(0, 0)], at(2, 0), 0.5)).toHaveLength(2);
    expect(nextLabel("点", ["点 1", "点 3"])).toBe("点 2");
  });
});
