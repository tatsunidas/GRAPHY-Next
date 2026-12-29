/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * Slicer の断面の上で測る道具の、画面に依存しない部分。点はすべて患者 LPS mm。
 * 距離は 3D の 2 点定規（{@link Measure3d}）に、ほかは患者座標の形（{@link PatientGeometry}）に保存する。
 */
import { measureGeometry, signedDistanceMm, type GeometrySpace, type LpsPlane, type LpsPoint, type PatientGeometry } from "../viewer/patientGeometry";
import { measureDistanceMm, type Measure3d } from "../viewer/roiMeasure3d";
import type { SlicerGeometry } from "../viewer/slicer";

export type MeasureTool = "select" | "point" | "distance" | "angle" | "contour" | "curve";
export const MEASURE_TOOLS: MeasureTool[] = ["select", "point", "distance", "angle", "contour", "curve"];
export type ShapeTool = Exclude<MeasureTool, "select">;

/** 決まった点数で確定する道具。輪郭・曲線は利用者が確定する。 */
export const FIXED_POINTS: Partial<Record<ShapeTool, number>> = { point: 1, distance: 2, angle: 3 };
export const MIN_POINTS: Record<ShapeTool, number> = { point: 1, distance: 2, angle: 3, contour: 3, curve: 2 };

export type DrawnOn = NonNullable<PatientGeometry["drawnOn"]>;

export function drawnOnOf(g: SlicerGeometry): DrawnOn {
  return { center: [...g.center], normal: [...g.normal], rowDir: [...g.rowDir], colDir: [...g.colDir] };
}

export function sectionPlane(g: SlicerGeometry): LpsPlane {
  return { origin: [...g.center], normal: [...g.normal], rowDir: [...g.rowDir] };
}

/** すべての点がこの断面の上（距離 `tolMm` 以内）にあるか。 */
export function onSection(points: LpsPoint[], g: SlicerGeometry, tolMm: number): boolean {
  const plane = sectionPlane(g);
  return points.length > 0 && points.every((p) => Math.abs(signedDistanceMm(p, plane)) <= tolMm);
}

/** 直前の点と `minMm` 以内の点は足さない（ダブルクリックの 2 打目）。 */
export function appendPoint(draft: LpsPoint[], p: LpsPoint, minMm: number): LpsPoint[] {
  const last = draft[draft.length - 1];
  if (last && Math.hypot(p[0] - last[0], p[1] - last[1], p[2] - last[2]) <= minMm) return draft;
  return [...draft, p];
}

export interface NewShapeContext {
  id: string;
  label: string;
  now: string;
  space: GeometrySpace;
  section: SlicerGeometry;
}

/** 描き終えた形。距離は定規、ほかは患者座標の形。点数が足りなければ null。 */
export function buildShape(
  tool: ShapeTool,
  points: LpsPoint[],
  ctx: NewShapeContext,
): { measure: Measure3d } | { geometry: PatientGeometry } | null {
  if (points.length < MIN_POINTS[tool]) return null;
  if (tool === "distance") {
    return {
      measure: {
        id: ctx.id, a: points[0], b: points[1], label: ctx.label, studyUid: ctx.space.studyUid, seriesUid: ctx.space.seriesUid,
        updatedAt: ctx.now, drawnOn: drawnOnOf(ctx.section), ...(ctx.space.t !== undefined ? { t: ctx.space.t } : {}),
      },
    };
  }
  const base = {
    id: ctx.id, label: ctx.label, space: ctx.space, drawnOn: drawnOnOf(ctx.section),
    provenance: { source: "user" as const }, review: "user" as const, updatedAt: ctx.now,
  };
  if (tool === "point") return { geometry: { ...base, kind: "point", point: points[0] } };
  return {
    geometry: {
      ...base,
      kind: tool,
      curve: { points: tool === "angle" ? points.slice(0, 3) : points, closed: tool === "contour", interpolation: "linear" },
      ...(tool === "contour" ? { plane: sectionPlane(ctx.section) } : {}),
    },
  };
}

/** 現在の断面を平面として残す（点の高さの基準）。 */
export function buildPlaneShape(ctx: NewShapeContext): PatientGeometry {
  return {
    id: ctx.id, kind: "plane", label: ctx.label, space: ctx.space, plane: sectionPlane(ctx.section), drawnOn: drawnOnOf(ctx.section),
    provenance: { source: "user" }, review: "user", updatedAt: ctx.now,
  };
}

/** 一覧の 1 行。 */
export interface ShapeRow {
  id: string;
  type: "point" | "plane" | "curve" | "contour" | "angle" | "distance";
  label: string;
  value: string;
  points: LpsPoint[];
  drawnOn: DrawnOn | null;
}

const fixed = (v: number) => v.toFixed(1);
/** 符号つきの距離。丸めて 0 になる値に符号を付けない。 */
export const signedMm = (v: number) => {
  const text = fixed(Math.abs(v));
  return `${text === "0.0" ? "" : v > 0 ? "+" : "−"}${text} mm`;
};

export function shapeRows(geometry: PatientGeometry[], measures: Measure3d[], basePlane: LpsPlane | null): ShapeRow[] {
  const rows: ShapeRow[] = geometry.map((g) => {
    const m = measureGeometry(g);
    let value = "—";
    if (g.kind === "point" && basePlane) value = signedMm(signedDistanceMm(g.point!, basePlane));
    else if (g.kind === "angle" && m.angleDeg !== undefined) value = `${fixed(m.angleDeg)}°`;
    else if (g.kind === "contour" && m.areaMm2 !== undefined) value = `${fixed(m.areaMm2)} mm²`;
    else if (g.kind === "curve" && m.lengthMm !== undefined) value = `${fixed(m.lengthMm)} mm`;
    const points = g.point ? [g.point] : (g.curve?.points ?? (g.plane ? [g.plane.origin] : []));
    return { id: g.id, type: g.kind, label: g.label ?? g.id, value, points, drawnOn: g.drawnOn ?? null };
  });
  for (const d of measures) {
    rows.push({ id: d.id, type: "distance", label: d.label || d.id, value: `${fixed(measureDistanceMm(d))} mm`, points: [d.a, d.b], drawnOn: d.drawnOn ?? null });
  }
  return rows;
}

/** 同じ種類の名前と重ならない番号を付ける（「輪郭 3」）。 */
export function nextLabel(typeName: string, existing: string[]): string {
  let n = 1;
  while (existing.includes(`${typeName} ${n}`)) n++;
  return `${typeName} ${n}`;
}
