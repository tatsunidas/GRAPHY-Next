/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * プラグインが患者座標の形（点・平面・曲線・輪郭）を読み、提案し、取り下げる。計算は本体の `patientGeometry`。
 *
 * <p>プラグインが置くものは必ず「提案」（`review: "proposed"`・出所は本体が入れる）。利用者のものと、
 * 利用者が採用・修正した提案は、読めるが消せない。対象は画面に開いている、保管庫のシリーズだけ。
 */
import {
  fitPlane,
  measureGeometry,
  planeAngleDeg,
  planeFromPointNormal,
  planeFromPoints,
  sanitizeGeometry,
  signedDistanceMm,
  footOnPlane,
  type LpsPlane,
  type LpsPoint,
  type PatientGeometry,
} from "../viewer/patientGeometry";
import type {
  PluginGeometryMeasureRequest,
  PluginGeometryMeasureResult,
  PluginGeometryProposal,
  PluginGeometryProposalResult,
  PluginManifest,
  PluginPatientGeometry,
  PluginSeriesRef,
} from "./pluginTypes";

export interface GeometryDeps {
  /** 画面に開いているシリーズ。 */
  openSeries: () => Array<{ patientKey: string; studyUid: string; seriesUid: string; imageId: string }>;
  /** 保管庫にある、患者座標を持つシリーズか（一時シリーズ・座標の無い画像は false）。 */
  hasPatientSpace: (seriesUid: string) => Promise<boolean>;
  frameOfReference: (imageId: string) => string | null;
  load: (patientKey: string) => Promise<unknown>;
  read: (patientKey: string, seriesUid: string) => PatientGeometry[];
  write: (patientKey: string, seriesUid: string, items: PatientGeometry[]) => Promise<{ ok: boolean; error?: string }>;
  newId: () => string;
  now: () => string;
}

export interface GeometryFilter {
  seriesUid?: string;
  frameOfReferenceUid?: string;
  kinds?: PluginPatientGeometry["kind"][];
}

const listeners = new Set<() => void>();
export function notifyPluginGeometry(): void {
  for (const l of listeners) l();
}
export function subscribePluginGeometry(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** 開いているシリーズ（同じシリーズを 2 枚開いていても 1 回）。 */
function openOnce(deps: GeometryDeps) {
  return [...new Map(deps.openSeries().map((s) => [s.seriesUid, s])).values()];
}

export async function getPluginGeometry(deps: GeometryDeps, filter: GeometryFilter = {}): Promise<PluginPatientGeometry[]> {
  const out: PluginPatientGeometry[] = [];
  for (const s of openOnce(deps)) {
    if (filter.seriesUid && s.seriesUid !== filter.seriesUid) continue;
    await deps.load(s.patientKey);
    for (const g of deps.read(s.patientKey, s.seriesUid)) {
      if (filter.frameOfReferenceUid && g.space.frameOfReferenceUid !== filter.frameOfReferenceUid) continue;
      if (filter.kinds && !filter.kinds.includes(g.kind)) continue;
      out.push({ ...structuredClone(g), measurements: measureGeometry(g) });
    }
  }
  return out;
}

const isPoint = (v: unknown): v is LpsPoint => Array.isArray(v) && v.length === 3 && v.every((x) => Number.isFinite(x));

function planeOf(p: LpsPlane | undefined): LpsPlane | string {
  if (!p || !isPoint(p.origin) || !isPoint(p.normal)) return "plane needs origin and normal (3 finite numbers each)";
  const made = planeFromPointNormal(p.origin, p.normal, p.rowDir);
  return made.ok ? made.plane : made.error;
}

/** 提案 1 件の形の部分を作る。文字列は断る理由。 */
function shapeOf(p: PluginGeometryProposal): Pick<PatientGeometry, "kind" | "point" | "plane" | "curve"> | string {
  if (p.kind === "point") return isPoint(p.point) ? { kind: p.kind, point: [...p.point] } : "point must be 3 finite numbers";
  if (p.kind === "plane") {
    const plane = planeOf(p.plane);
    return typeof plane === "string" ? plane : { kind: p.kind, plane };
  }
  if (p.kind !== "curve" && p.kind !== "contour") return "unknown kind";
  const c = p.curve;
  const min = p.kind === "contour" ? 3 : 2;
  if (!c || !Array.isArray(c.points) || c.points.length < min || !c.points.every(isPoint)) return `curve needs ${min} or more finite points`;
  if (c.interpolation !== "linear" && c.interpolation !== "catmullRom") return "curve.interpolation must be linear or catmullRom";
  if (p.kind === "contour" && c.closed !== true) return "a contour must be closed";
  if (typeof c.closed !== "boolean") return "curve.closed must be a boolean";
  const curve = { points: c.points.map((q) => [...q] as LpsPoint), closed: c.closed, interpolation: c.interpolation };
  if (p.plane === undefined) return { kind: p.kind, curve };
  const plane = planeOf(p.plane);
  return typeof plane === "string" ? plane : { kind: p.kind, curve, plane };
}

export async function proposePluginGeometry(
  m: PluginManifest,
  deps: GeometryDeps,
  reference: PluginSeriesRef,
  objects: PluginGeometryProposal[],
): Promise<PluginGeometryProposalResult> {
  try {
    const target = openOnce(deps).find((s) => s.seriesUid === reference?.seriesUid);
    if (!target) return { ok: false, error: "the reference series is not open in the viewer" };
    if (!(await deps.hasPatientSpace(target.seriesUid))) return { ok: false, error: "the reference series is not stored or has no patient coordinates" };
    if (!Array.isArray(objects) || objects.length === 0) return { ok: false, error: "objects must be a non-empty array" };
    await deps.load(target.patientKey);
    const createdAt = deps.now();
    const added: PatientGeometry[] = [];
    const rejected: { index: number; reason: string }[] = [];
    objects.forEach((o, index) => {
      const shape = o ? shapeOf(o) : "empty entry";
      if (typeof shape === "string") return void rejected.push({ index, reason: shape });
      const made = sanitizeGeometry({
        ...shape,
        id: deps.newId(),
        label: typeof o.label === "string" ? o.label : null,
        space: { frameOfReferenceUid: deps.frameOfReference(target.imageId), studyUid: target.studyUid, seriesUid: target.seriesUid },
        provenance: { source: "plugin", pluginId: m.id, pluginVersion: m.version, createdAt },
        review: "proposed",
        updatedAt: createdAt,
        ...(typeof o.pluginKey === "string" ? { pluginKey: o.pluginKey } : {}),
      });
      if (made) added.push(made);
      else rejected.push({ index, reason: "invalid object" });
    });
    if (added.length) {
      const saved = await deps.write(target.patientKey, target.seriesUid, [...deps.read(target.patientKey, target.seriesUid), ...added]);
      notifyPluginGeometry();
      if (!saved.ok) return { ok: false, error: saved.error ?? "save failed", rejected };
    }
    return { ok: added.length > 0, ids: added.map((g) => g.id), rejected };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** 自分の提案のうち、まだ採否の決まっていないものを取り下げる。返すのは消した数。 */
export async function withdrawPluginGeometry(m: PluginManifest, deps: GeometryDeps, ids: string[]): Promise<number> {
  const wanted = new Set(ids);
  let count = 0;
  for (const s of openOnce(deps)) {
    await deps.load(s.patientKey);
    const all = deps.read(s.patientKey, s.seriesUid);
    const keep = all.filter((g) => !(wanted.has(g.id) && g.review === "proposed" && g.provenance.source === "plugin" && g.provenance.pluginId === m.id));
    if (keep.length === all.length) continue;
    const saved = await deps.write(s.patientKey, s.seriesUid, keep);
    if (saved.ok) count += all.length - keep.length;
  }
  if (count) notifyPluginGeometry();
  return count;
}

/** 保存しない計算。値は一覧に出るものと同じ関数から出す。 */
export function measurePluginGeometry(req: PluginGeometryMeasureRequest): PluginGeometryMeasureResult {
  const fail = (error: string): PluginGeometryMeasureResult => ({ ok: false, error });
  if (req?.kind === "pointPlaneDistance") {
    const plane = planeOf(req.plane);
    if (typeof plane === "string") return fail(plane);
    if (!isPoint(req.point)) return fail("point must be 3 finite numbers");
    return { ok: true, distanceMm: signedDistanceMm(req.point, plane), foot: footOnPlane(req.point, plane) };
  }
  if (req?.kind === "planeAngle") {
    const a = planeOf(req.a);
    const b = planeOf(req.b);
    if (typeof a === "string") return fail(a);
    if (typeof b === "string") return fail(b);
    return { ok: true, angleDeg: planeAngleDeg(a, b) };
  }
  if (req?.kind === "planeFromPoints") {
    if (!Array.isArray(req.points) || req.points.length !== 3 || !req.points.every(isPoint)) return fail("points must be 3 finite points");
    if (!(req.minSpacingMm > 0)) return fail("minSpacingMm must be positive");
    const made = planeFromPoints(req.points[0], req.points[1], req.points[2], req.minSpacingMm);
    return made.ok ? { ok: true, plane: made.plane } : fail(made.error);
  }
  if (req?.kind === "fitPlane") {
    if (!Array.isArray(req.points) || !req.points.every(isPoint)) return fail("points must be finite points");
    const made = fitPlane(req.points);
    return made.ok ? { ok: true, plane: made.plane, rmsMm: made.rmsMm } : fail(made.error);
  }
  if (req?.kind === "curve" || req?.kind === "contour") {
    const curve = req.kind === "curve" ? req.curve : { points: req.points, closed: true, interpolation: "linear" as const };
    const shape = shapeOf({ kind: req.kind, curve, ...(req.kind === "contour" ? { plane: req.plane } : {}) });
    if (typeof shape === "string") return fail(shape);
    return { ok: true, measurements: measureGeometry(shape as PatientGeometry) };
  }
  return fail("unknown kind");
}
