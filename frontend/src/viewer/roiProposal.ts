/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * プラグインが提案する ROI の規則（純関数）。出所と採否は本体のキー（`graphy.*`）に持ち、
 * プラグインの `setRoiMeta`（`plugin.<id>.` の下だけ）からは書けない。
 */
import type { LpsPoint } from "./patientGeometry";
import { placeOnSlice, type SlicePlane } from "./proposalSlice";
import { isSelfIntersecting } from "./roiCreate";

export type ProposalKind = "closedPolygon" | "closedSpline" | "openPolyline" | "point";

export interface RoiProposal {
  kind: ProposalKind;
  /** 患者座標 LPS（mm）。閉じる形は始点を繰り返さない。 */
  pointsLps: LpsPoint[];
  label?: string;
}

export type RoiReview = "user" | "proposed" | "accepted" | "edited";
export type RoiProvenance = { source: "user" } | { source: "plugin"; pluginId: string; pluginVersion: string };
export type ProposalReject = "bad-request" | "too-few-points" | "too-many-points" | "not-finite" | "off-slice" | "self-intersecting";

const REVIEW = "graphy.review";
const PROVENANCE = "graphy.provenance";
const PROVIDER = "graphy.proposedBy";
const SHAPE = "graphy.shape";
const KEYS = [REVIEW, PROVENANCE, PROVIDER, SHAPE];

/** 1 回の提案の件数と、1 件の頂点数の上限（自己交差の検査が O(n²) のため）。 */
export const MAX_PROPOSALS = 500;
export const MAX_PROPOSAL_POINTS = 1024;
const MIN_POINTS: Record<ProposalKind, number> = { closedPolygon: 3, closedSpline: 3, openPolyline: 2, point: 1 };

export const reviewOf = (custom: Record<string, string> | undefined): RoiReview => {
  const r = custom?.[REVIEW];
  return r === "proposed" || r === "accepted" || r === "edited" ? r : "user";
};

export function provenanceOf(custom: Record<string, string> | undefined): RoiProvenance {
  const p = custom?.[PROVENANCE];
  if (!p?.startsWith("plugin:")) return { source: "user" };
  const at = p.lastIndexOf("@");
  return { source: "plugin", pluginId: p.slice("plugin:".length, at), pluginVersion: p.slice(at + 1) };
}

export const proposerName = (custom: Record<string, string> | undefined): string | undefined => custom?.[PROVIDER];

/** このプラグインが取り下げられるのは、自分の提案で、まだ採用も修正もされていないものだけ。 */
export function canWithdraw(custom: Record<string, string> | undefined, pluginId: string): boolean {
  const p = provenanceOf(custom);
  return reviewOf(custom) === "proposed" && p.source === "plugin" && p.pluginId === pluginId;
}

/** 形の指紋（0.01 mm で丸める）。形が変わったかだけを見る。 */
export const shapeSignature = (points: ReadonlyArray<ReadonlyArray<number>>): string =>
  points.map((p) => p.map((v) => Math.round(v * 100)).join(",")).join(";");

export function proposalMeta(by: { pluginId: string; pluginName: string; version: string }, signature: string): Record<string, string> {
  return { [REVIEW]: "proposed", [PROVENANCE]: `plugin:${by.pluginId}@${by.version}`, [PROVIDER]: by.pluginName.slice(0, 60), [SHAPE]: signature };
}

export const reviewPatch = (review: "accepted" | "edited"): Record<string, string> => ({ [REVIEW]: review });

/** まだ提案のままで、形が指紋と違う（利用者が直した）。 */
export function wasEdited(custom: Record<string, string> | undefined, signature: string): boolean {
  return reviewOf(custom) === "proposed" && !!custom?.[SHAPE] && custom[SHAPE] !== signature;
}

/** 利用者が写した ROI は利用者のもの。出所と採否を引き継がない。 */
export function withoutProposalMeta(custom: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(custom).filter(([k]) => !KEYS.includes(k)));
}

export interface ProposalSlicePlane extends SlicePlane {
  rowCos: LpsPoint;
  colCos: LpsPoint;
  /** このスライスが代表する厚みの半分（mm）。 */
  halfSpacingMm: number;
}

const dot = (a: ReadonlyArray<number>, b: ReadonlyArray<number>) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** 1 件を検査し、置くスライスと、面へ射影した頂点を返す。 */
export function planProposal(
  p: RoiProposal,
  planes: ReadonlyArray<ProposalSlicePlane>,
): { ok: true; sliceIndex: number; points: LpsPoint[] } | { ok: false; reason: ProposalReject } {
  if (!p || !(p.kind in MIN_POINTS) || !Array.isArray(p.pointsLps) || !p.pointsLps.every((q) => Array.isArray(q) && q.length === 3)) {
    return { ok: false, reason: "bad-request" };
  }
  const n = p.pointsLps.length;
  if (n < MIN_POINTS[p.kind]) return { ok: false, reason: "too-few-points" };
  if (n > (p.kind === "point" ? 1 : MAX_PROPOSAL_POINTS)) return { ok: false, reason: "too-many-points" };
  if (!p.pointsLps.every((q) => q.every((v) => typeof v === "number" && Number.isFinite(v)))) return { ok: false, reason: "not-finite" };
  const placed = placeOnSlice(p.pointsLps, planes, Infinity);
  if (!placed.ok || placed.maxDistanceMm > planes[placed.sliceIndex].halfSpacingMm + 1e-6) return { ok: false, reason: "off-slice" };
  const s = planes[placed.sliceIndex];
  const points = p.pointsLps.map((q) => {
    const d = dot([q[0] - s.ipp[0], q[1] - s.ipp[1], q[2] - s.ipp[2]], s.normal);
    return [q[0] - d * s.normal[0], q[1] - d * s.normal[1], q[2] - d * s.normal[2]] as LpsPoint;
  });
  if (p.kind === "closedPolygon" || p.kind === "closedSpline") {
    const flat = points.map((q) => [dot(q, s.rowCos), dot(q, s.colCos)] as [number, number]);
    if (isSelfIntersecting(flat)) return { ok: false, reason: "self-intersecting" };
  }
  return { ok: true, sliceIndex: placed.sliceIndex, points };
}
