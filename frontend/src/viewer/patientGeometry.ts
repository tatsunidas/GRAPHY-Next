/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 患者座標（LPS, mm）の点・平面・曲線・輪郭と、その計測（純関数）。画素やスライス番号はここに持ち込まない。
 *
 * 2 つの形にまたがる計測は、同じ座標系（FrameOfReferenceUID が同じ。無ければ同じシリーズ）の間だけ行う。
 */
import { angleBetweenDeg } from "./angleExact";
import { Centerline3D, SAMPLES_PER_SEGMENT } from "./centerline";
import { contourMetrics2D, type ContourMetrics } from "./contourMetrics";
import { jacobiEigenvectors } from "./jacobiEigen";

export type LpsPoint = [number, number, number];

/** 平面。`normal` の向きが符号つき距離の正の側。 */
export interface LpsPlane {
  origin: LpsPoint;
  /** 単位ベクトル。 */
  normal: LpsPoint;
  /** 面内の行方向（単位・normal に直交）。無ければ {@link defaultRowDir}。 */
  rowDir?: LpsPoint;
}

export interface LpsCurve {
  points: LpsPoint[];
  closed: boolean;
  interpolation: "linear" | "catmullRom";
}

export interface GeometrySpace {
  frameOfReferenceUid: string | null;
  studyUid: string;
  seriesUid: string;
  c?: number;
  t?: number;
}

/** `angle` は 3 点（端・頂点・端）の開いた折れ線。 */
export type PatientGeometryKind = "point" | "plane" | "curve" | "contour" | "angle";

export interface PatientGeometry {
  id: string;
  kind: PatientGeometryKind;
  label: string | null;
  space: GeometrySpace;
  point?: LpsPoint;
  plane?: LpsPlane;
  curve?: LpsCurve;
  /** 描いた断面（同じ断面で見直すため）。 */
  drawnOn?: { center: LpsPoint; normal: LpsPoint; rowDir: LpsPoint; colDir: LpsPoint };
  provenance: { source: "user" } | { source: "plugin"; pluginId: string; pluginVersion: string; createdAt: string };
  review: "user" | "proposed" | "accepted" | "edited";
  updatedAt?: string;
  /** 提案したプラグイン自身の鍵。 */
  pluginKey?: string;
}

export type GeometryError = "not-finite" | "zero-normal" | "row-not-orthogonal" | "collinear" | "too-few-points";
export type GeometryResult<T> = ({ ok: true } & T) | { ok: false; error: GeometryError };

const sub = (a: LpsPoint, b: LpsPoint): LpsPoint => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: LpsPoint, b: LpsPoint): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: LpsPoint, b: LpsPoint): LpsPoint => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const length = (a: LpsPoint): number => Math.hypot(a[0], a[1], a[2]);
const scale = (a: LpsPoint, s: number): LpsPoint => [a[0] * s, a[1] * s, a[2] * s];
const finite = (...ps: LpsPoint[]): boolean => ps.every((p) => p.every((x) => Number.isFinite(x)));
const unit = (a: LpsPoint): LpsPoint | null => {
  const n = length(a);
  return n > 0 && Number.isFinite(n) ? scale(a, 1 / n) : null;
};

/** 患者軸 L・P・S のうち法線に最も直交に近いもの（同じなら L→P→S）を面内に落とした向き。 */
export function defaultRowDir(normal: LpsPoint): LpsPoint {
  let k = 0;
  for (let i = 1; i < 3; i++) if (Math.abs(normal[i]) < Math.abs(normal[k])) k = i;
  const axis: LpsPoint = [0, 0, 0];
  axis[k] = 1;
  return unit(sub(axis, scale(normal, dot(axis, normal))))!;
}

/** 点と法線から平面を作る。法線は長さ 1 にそろえる（向きは変えない）。 */
export function planeFromPointNormal(origin: LpsPoint, normal: LpsPoint, rowDir?: LpsPoint): GeometryResult<{ plane: LpsPlane }> {
  if (!finite(origin, normal) || (rowDir && !finite(rowDir))) return { ok: false, error: "not-finite" };
  const n = unit(normal);
  if (!n) return { ok: false, error: "zero-normal" };
  let row = defaultRowDir(n);
  if (rowDir) {
    const r = unit(rowDir);
    if (!r || Math.abs(dot(r, n)) > 1e-6) return { ok: false, error: "row-not-orthogonal" };
    row = r;
  }
  return { ok: true, plane: { origin: [...origin], normal: n, rowDir: row } };
}

/**
 * 3 点から平面を作る。法線は (b−a)×(c−a) の向き。三角形の最長辺に対する高さが `minHeightMm`
 * （元の画像の最小ボクセル間隔）未満なら、その解像度では向きが決まらないので作らない。
 */
export function planeFromPoints(a: LpsPoint, b: LpsPoint, c: LpsPoint, minHeightMm: number): GeometryResult<{ plane: LpsPlane }> {
  if (!finite(a, b, c) || !(minHeightMm > 0)) return { ok: false, error: "not-finite" };
  const n = cross(sub(b, a), sub(c, a));
  const longest = Math.max(length(sub(b, a)), length(sub(c, b)), length(sub(a, c)));
  if (!(longest > 0) || !(length(n) / longest >= minHeightMm)) return { ok: false, error: "collinear" };
  return planeFromPointNormal(a, n);
}

/** 平面から点までの符号つき距離（mm）。`plane.normal` は単位ベクトル。 */
export function signedDistanceMm(point: LpsPoint, plane: LpsPlane): number {
  return dot(sub(point, plane.origin), plane.normal);
}

/** 点から平面へ下ろした垂線の足。 */
export function footOnPlane(point: LpsPoint, plane: LpsPlane): LpsPoint {
  return sub(point, scale(plane.normal, signedDistanceMm(point, plane)));
}

/** 2 平面のなす角（0〜90 度）。逆余弦を使わない（平行に近いとき NaN や桁落ちを起こすため）。 */
export function planeAngleDeg(a: LpsPlane, b: LpsPlane): number {
  return (Math.atan2(length(cross(a.normal, b.normal)), Math.abs(dot(a.normal, b.normal))) * 180) / Math.PI;
}

/**
 * 曲線を折れ線にする。`linear` は点のまま（閉じていても始点は繰り返さない）。`catmullRom` は本体の
 * {@link Centerline3D} と同じ補間で標本化する。閉じた曲線は前後の点を回り込ませる。
 */
export function samplePolyline(curve: LpsCurve): LpsPoint[] {
  const p = curve.points;
  if (curve.interpolation === "linear" || p.length < 3) return p.map((q) => [...q]);
  const line = new Centerline3D();
  const control = curve.closed ? [p[p.length - 1], ...p, p[0], p[1]] : p;
  control.forEach((q) => line.addControlPoint([...q]));
  const first = curve.closed ? 1 : 0;
  const segments = curve.closed ? p.length : p.length - 1;
  const count = segments * SAMPLES_PER_SEGMENT + (curve.closed ? 0 : 1);
  return Array.from({ length: count }, (_, i) => line.evaluatePosition(first + i / SAMPLES_PER_SEGMENT));
}

/** 折れ線の長さ（閉じていれば周囲長）。 */
export function polylineLengthMm(points: LpsPoint[], closed: boolean): number {
  let sum = 0;
  for (let i = 1; i < points.length; i++) sum += length(sub(points[i], points[i - 1]));
  if (closed && points.length > 2) sum += length(sub(points[0], points[points.length - 1]));
  return sum;
}

/** 最小二乗平面と、そこからの距離の二乗平均平方根。点がほぼ一直線なら向きが決まらない。 */
export function fitPlane(points: LpsPoint[]): GeometryResult<{ plane: LpsPlane; rmsMm: number }> {
  if (points.length < 3) return { ok: false, error: "too-few-points" };
  if (!finite(...points)) return { ok: false, error: "not-finite" };
  const c: LpsPoint = [0, 0, 0];
  for (const p of points) for (let k = 0; k < 3; k++) c[k] += p[k] / points.length;
  const cov = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (const p of points) {
    const d = sub(p, c);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) cov[i][j] += (d[i] * d[j]) / points.length;
  }
  const spread = jacobiEigenvectors(cov)
    .map((v) => ({ v, s: points.reduce((sum, p) => sum + dot(sub(p, c), v) ** 2, 0) / points.length }))
    .sort((a, b) => a.s - b.s);
  if (!(spread[1].s > 1e-12 * spread[2].s)) return { ok: false, error: "collinear" };
  // 固有ベクトルの符号は決まらないので、点の並びが反時計回りに見える側を法線にする。
  let area: LpsPoint = [0, 0, 0];
  for (let i = 0; i < points.length; i++) {
    const x = cross(sub(points[i], c), sub(points[(i + 1) % points.length], c));
    area = [area[0] + x[0], area[1] + x[1], area[2] + x[2]];
  }
  const normal = dot(spread[0].v, area) < 0 ? scale(spread[0].v, -1) : spread[0].v;
  const plane = planeFromPointNormal(c, normal);
  return plane.ok ? { ok: true, plane: plane.plane, rmsMm: Math.sqrt(spread[0].s) } : plane;
}

/** 点を平面の座標（行方向, 列方向＝normal×row）へ落とす。 */
export function toPlane2D(points: LpsPoint[], plane: LpsPlane): [number, number][] {
  const row = plane.rowDir ?? defaultRowDir(plane.normal);
  const col = cross(plane.normal, row);
  return points.map((p) => {
    const d = sub(p, plane.origin);
    return [dot(d, row), dot(d, col)];
  });
}

/** 本体が算出する値。保存せず、読み出すたびに形から計算する。 */
export interface GeometryMeasurements {
  lengthMm?: number;
  /** 2 点目を頂点とする角（0〜180 度）。 */
  angleDeg?: number;
  /** 閉じた形を平面（形が持つ面。無ければ最小二乗平面）へ射影した面積。交差していれば出さない。 */
  areaMm2?: number;
  planarityRmsMm?: number;
  contour?: ContourMetrics;
}

export function measureGeometry(g: PatientGeometry): GeometryMeasurements {
  if (g.kind === "angle") {
    const p = g.curve?.points;
    const angleDeg = p?.length === 3 ? angleBetweenDeg(p[1], p[0], p[2], p[1]) : undefined;
    return angleDeg === undefined ? {} : { angleDeg };
  }
  if (!g.curve || (g.kind !== "curve" && g.kind !== "contour")) return {};
  const line = samplePolyline(g.curve);
  const out: GeometryMeasurements = { lengthMm: polylineLengthMm(line, g.curve.closed) };
  const fit = fitPlane(line);
  if (!fit.ok) return out;
  const plane = g.plane ?? fit.plane;
  out.planarityRmsMm = fit.rmsMm;
  if (!g.curve.closed) return out;
  const metrics = contourMetrics2D(toPlane2D(line, plane));
  if (!metrics.ok) return out;
  const { ok: _ok, ...contour } = metrics;
  out.contour = contour;
  if (contour.areaMm2 !== null) out.areaMm2 = contour.areaMm2;
  return out;
}

/** 2 つの形の間で計測してよいか。 */
export function sameSpace(a: GeometrySpace, b: GeometrySpace): boolean {
  if (a.frameOfReferenceUid || b.frameOfReferenceUid) return a.frameOfReferenceUid === b.frameOfReferenceUid;
  return a.seriesUid === b.seriesUid;
}

/** 点から平面までの符号つき距離。座標系が違えば値を返さない。 */
export function pointToPlane(point: PatientGeometry, plane: PatientGeometry): { ok: true; distanceMm: number; foot: LpsPoint } | { ok: false; error: "wrong-kind" | "different-space" } {
  if (!point.point || !plane.plane) return { ok: false, error: "wrong-kind" };
  if (!sameSpace(point.space, plane.space)) return { ok: false, error: "different-space" };
  return { ok: true, distanceMm: signedDistanceMm(point.point, plane.plane), foot: footOnPlane(point.point, plane.plane) };
}

// ── 保存ファイル ──────────────────────────────────────────────────────

const isPoint = (v: unknown): v is LpsPoint => Array.isArray(v) && v.length === 3 && v.every((x) => Number.isFinite(x));

function isPlane(v: unknown): v is LpsPlane {
  const p = v as Partial<LpsPlane> | null;
  return !!p && isPoint(p.origin) && isPoint(p.normal) && length(p.normal) > 0 && (p.rowDir === undefined || isPoint(p.rowDir));
}

/** 読み込んだ 1 件を確かめる。壊れていれば null。**座標は書き換えない**（保存した値のまま返す）。 */
export function sanitizeGeometry(v: unknown): PatientGeometry | null {
  const g = v as Partial<PatientGeometry> | null;
  if (!g || typeof g.id !== "string" || !g.id) return null;
  const space = g.space as Partial<GeometrySpace> | undefined;
  if (!space || typeof space.studyUid !== "string" || typeof space.seriesUid !== "string") return null;
  if (space.frameOfReferenceUid !== null && typeof space.frameOfReferenceUid !== "string") return null;
  if (g.kind === "point") {
    if (!isPoint(g.point)) return null;
  } else if (g.kind === "plane") {
    if (!isPlane(g.plane)) return null;
  } else if (g.kind === "angle") {
    const c = g.curve;
    if (!c || !Array.isArray(c.points) || c.points.length !== 3 || !c.points.every(isPoint)) return null;
    if (c.closed !== false || c.interpolation !== "linear") return null;
  } else if (g.kind === "curve" || g.kind === "contour") {
    const c = g.curve;
    const min = g.kind === "contour" ? 3 : 2;
    if (!c || !Array.isArray(c.points) || c.points.length < min || !c.points.every(isPoint)) return null;
    if (typeof c.closed !== "boolean" || (c.interpolation !== "linear" && c.interpolation !== "catmullRom")) return null;
    if (g.plane !== undefined && !isPlane(g.plane)) return null;
  } else {
    return null;
  }
  if (g.provenance?.source !== "user" && g.provenance?.source !== "plugin") return null;
  if (g.review !== "user" && g.review !== "proposed" && g.review !== "accepted" && g.review !== "edited") return null;
  return { ...(g as PatientGeometry), label: typeof g.label === "string" ? g.label : null };
}

/** 保存の競合で混ぜる（定規と同じ規則）: 新しい `updatedAt`、同時刻はローカル、墓標の id は除く、id 順。 */
export function mergeGeometry(remote: PatientGeometry[], local: PatientGeometry[], buried: ReadonlySet<string>): PatientGeometry[] {
  const byId = new Map<string, PatientGeometry>();
  for (const r of remote) byId.set(r.id, r);
  for (const l of local) {
    const r = byId.get(l.id);
    byId.set(l.id, r && (r.updatedAt ?? "") > (l.updatedAt ?? "") ? r : l);
  }
  for (const id of buried) byId.delete(id);
  return [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
