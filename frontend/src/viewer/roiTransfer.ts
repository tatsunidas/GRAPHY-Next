/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * ROI を別シリーズへ**患者座標（LPS・mm）で**写す（純関数）。
 *
 * <p>既存の貼り付け（`roiClipboard`）は宛先画像の**相対位置（画素）**で置くので、視野の違う PET と CT では患者の同じ場所に載らない。
 * こちらは ROI の頂点（患者座標）を、宛先シリーズの**最も近いスライス**の面へ垂直に落として、その画素へ置く。
 * 面の幾何は `crossPoint`（最近傍・範囲外判定）と `sliceSync` の約束を再利用し、新しい変換式は足さない。
 *
 * <h3>写さない場合（一部だけ写すことはしない・黙って近似しない）</h3>
 * <ul>
 *   <li>`noGeometry`: 元か宛先に幾何（IPP・IOP）が無い（XA など）。world が患者座標でない。</li>
 *   <li>`forMismatch`: Frame of Reference が違う、または分からない。座標が一致する保証が無い（位置合わせ未了）。</li>
 *   <li>`outOfRange`: ROI の面が宛先の範囲の外（端のスライスから隣までの間隔の半分より外）。</li>
 *   <li>`tilted`: 宛先の面と ROI の面が傾いていて、頂点の落とし込みが宛先スライスの担当範囲（間隔の半分）を超える。</li>
 *   <li>`unmappable`: 頂点が 1 つでも宛先の画素へ写せない。</li>
 * </ul>
 */
import { nearestSliceForPoint, projectOntoSlice, type Vec3 } from "./crossPoint";
import type { SliceSyncState } from "./sliceSync";
import type { RoiClipboardEntry } from "./roiClipboard";
import type { PointPx } from "./roiRead";

/** 写す元の ROI（患者座標のまま）。 */
export interface RoiWorldEntry {
  tool: string;
  /** `handles.points`（患者 LPS）。 */
  pointsWorld: number[][];
  /** `contour.polyline`（患者 LPS）。輪郭系以外では空。 */
  polylineWorld: number[][];
  /** 元の Frame of Reference UID。無ければ null。 */
  frameOfReferenceUid: string | null;
  /** 元の画像が幾何（IPP・IOP）を持つか。無ければ world は患者座標ではない。 */
  hasGeometry: boolean;
  text?: string;
  isOpenContour?: boolean;
  splineType?: string;
  isLocked?: boolean;
  label?: string;
  description?: string;
  custom?: Record<string, string>;
  style?: Record<string, unknown>;
  sourcePatientKey?: string;
}

/** 宛先シリーズ（解決済みで受ける）。 */
export interface TransferDest {
  /** スタックの imageId（IPP の並びと同じ順）。 */
  imageIds: readonly string[];
  /** 各スライスの IPP（無ければ null）。 */
  ipps: ReadonlyArray<Vec3 | null>;
  /** スライス法線（IOP の外積・正規化）。無ければ null。 */
  normal: Vec3 | null;
  frameOfReferenceUid: string | null;
  /** 宛先画像 `imageId` の面上の患者座標 → 画素（左上 0）。写せなければ null。 */
  toPx(imageId: string, world: readonly [number, number, number]): PointPx | null;
}

export type TransferFailure = "noGeometry" | "forMismatch" | "outOfRange" | "tilted" | "unmappable";

export type TransferResult =
  | { ok: true; sliceIndex: number; imageId: string; /** ROI の重心から宛先スライスの面までの距離（mm）。 */ distMm: number; entry: RoiClipboardEntry }
  | { ok: false; reason: TransferFailure };

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const finite3 = (p: ArrayLike<number> | undefined): p is ArrayLike<number> =>
  !!p && p.length >= 3 && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Number.isFinite(p[2]);

/** スライス `z` の担当範囲（両隣までの間隔の半分のうち大きい方）。隣が無い（1 枚だけ）なら null。`nearestSliceForPoint` と同じ規則。 */
function halfInterval(ipps: ReadonlyArray<Vec3 | null>, normal: Vec3, z: number): number | null {
  const s0 = ipps[z] ? dot(ipps[z] as Vec3, normal) : null;
  if (s0 === null) return null;
  const gaps: number[] = [];
  for (const nz of [z - 1, z + 1]) {
    const q = ipps[nz];
    if (q) gaps.push(Math.abs(dot(q, normal) - s0));
  }
  return gaps.length ? Math.max(...gaps) / 2 : null;
}

/** 1 枚だけのシリーズで、面と同一とみなす許容（mm）。`crossPoint` と同じ。 */
const SINGLE_SLICE_EPS_MM = 1e-3;

export function transferEntryToStack(entry: RoiWorldEntry, dest: TransferDest): TransferResult {
  const fail = (reason: TransferFailure): TransferResult => ({ ok: false, reason });
  const world = [...entry.pointsWorld, ...entry.polylineWorld];
  if (!entry.hasGeometry || world.length === 0 || !world.every((w) => finite3(w))) return fail("noGeometry");
  if (!dest.normal || !dest.ipps.some((q) => q !== null)) return fail("noGeometry");
  // 不明を一致とみなさない（空文字・null は不明）。
  if (!entry.frameOfReferenceUid || !dest.frameOfReferenceUid || entry.frameOfReferenceUid !== dest.frameOfReferenceUid) {
    return fail("forMismatch");
  }
  const st: SliceSyncState = { index: 0, nZ: dest.ipps.length, ipps: [...dest.ipps], normal: dest.normal };
  const sum = world.reduce((a, w) => [a[0] + w[0], a[1] + w[1], a[2] + w[2]], [0, 0, 0]);
  const c: Vec3 = [sum[0] / world.length, sum[1] / world.length, sum[2] / world.length];
  const near = nearestSliceForPoint(st, c);
  if (!near) return fail("noGeometry");
  if (!near.inRange) return fail("outOfRange");
  const z = near.z;
  const imageId = dest.imageIds[z];
  if (!imageId) return fail("noGeometry");

  // 全頂点を宛先の面へ垂直に落とす。落とし込みが担当範囲を超えるほど傾いているなら、面 ROI の写しとして成り立たない。
  const onPlane = { ...st, index: z };
  const allowed = halfInterval(dest.ipps, dest.normal, z) ?? SINGLE_SLICE_EPS_MM;
  const toPlane = (pts: number[][]): Vec3[] | null => {
    const out: Vec3[] = [];
    for (const w of pts) {
      const p = projectOntoSlice(onPlane, [w[0], w[1], w[2]]);
      if (!p) return null;
      out.push(p);
    }
    return out;
  };
  const dists = world.map((w) => {
    const ipp = dest.ipps[z] as Vec3;
    return Math.abs(dot([w[0], w[1], w[2]] as Vec3, dest.normal as Vec3) - dot(ipp, dest.normal as Vec3));
  });
  // 重心（最近傍の決定）ではなく**全頂点**の最大で見る（傾いた面は端の頂点ほど離れる）。
  if (Math.max(...dists) > allowed + 1e-9) return fail("tilted");
  const pPts = toPlane(entry.pointsWorld);
  const pLine = toPlane(entry.polylineWorld);
  if (!pPts || !pLine) return fail("noGeometry");
  const toPxAll = (pts: Vec3[]): PointPx[] | null => {
    const out: PointPx[] = [];
    for (const p of pts) {
      const px = dest.toPx(imageId, p);
      if (!px || !Number.isFinite(px[0]) || !Number.isFinite(px[1])) return null;
      out.push(px);
    }
    return out;
  };
  const pointsPx = toPxAll(pPts);
  const polylinePx = toPxAll(pLine);
  if (!pointsPx || !polylinePx) return fail("unmappable");

  const out: RoiClipboardEntry = {
    tool: entry.tool,
    pointsPx,
    polylinePx,
    ...(entry.text ? { text: entry.text } : {}),
    ...(entry.isOpenContour !== undefined ? { isOpenContour: entry.isOpenContour } : {}),
    ...(entry.splineType ? { splineType: entry.splineType } : {}),
    ...(entry.isLocked ? { isLocked: true } : {}),
    ...(entry.label ? { label: entry.label } : {}),
    ...(entry.description ? { description: entry.description } : {}),
    ...(entry.custom ? { custom: { ...entry.custom } } : {}),
    ...(entry.style ? { style: { ...entry.style } } : {}),
    ...(entry.sourcePatientKey ? { sourcePatientKey: entry.sourcePatientKey } : {}),
  };
  return { ok: true, sliceIndex: z, imageId, distMm: near.distMm, entry: out };
}
