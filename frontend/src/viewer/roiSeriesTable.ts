/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 同じ ROI の組を複数のシリーズに当てて、シリーズ×ROI の統計表を作る。
 *
 * <p>ROI は患者座標 LPS（mm）で持ち、シリーズごとの格子へ写す（画素番号は持ち回らない）。
 * 内外の判定はボクセル中心。楕円体・直方体は 3D ROI と同じ {@link containsPoint}、平面の多角形は
 * 2D の ROI 統計と同じ {@link sampleInsideMeshIndices}。要約統計も ROI 統計と同じ {@link summarizeValues}。
 *
 * <p>値を作れないセルは `stats: null` と理由を返す。ボリュームの外にはみ出す ROI は、
 * 入った分だけの値にせず `partly-outside` にする。
 */
import { containsPoint } from "./roi3dBox";
import { sampleInsideMeshIndices, summarizeValues, type RoiValueStats } from "./roiStats";

type Vec3 = [number, number, number];

export type SeriesRoi =
  /** 世界座標の軸に平行な楕円体・直方体。`size` は X・Y・Z の全長 mm（3D ROI と同じ）。 */
  | { name: string; shape: "ellipsoid" | "box"; center: Vec3; size: Vec3 }
  /** 平面の閉多角形（頂点は LPS mm、始点を繰り返さない）。面はスライスに平行であること。 */
  | { name: string; shape: "polygon"; verticesLps: Vec3[] };

export interface SeriesRoiSet {
  /** ROI を置いた座標系。これと違うシリーズには値を作らない。 */
  frameOfReferenceUid: string;
  rois: SeriesRoi[];
}

export type SeriesRoiReason =
  | "frame-of-reference"
  | "no-geometry"
  | "non-uniform-spacing"
  | "load-failed"
  | "outside-volume"
  | "partly-outside"
  | "oblique-plane"
  | "no-voxels"
  | "no-values";

export interface SeriesRoiRow {
  /** 要求の `series` の順番（同じシリーズを別の c / t で並べても区別できる）。 */
  seriesIndex: number;
  seriesUid: string;
  studyUid: string | null;
  modality: string | null;
  unit: string | null;
  roiName: string;
  stats: RoiValueStats | null;
  reason: SeriesRoiReason | null;
  /** 多角形だけ: ROI の面と、測ったスライスの面の距離 mm。 */
  sliceOffsetMm: number | null;
}

/** 測る対象（`loadVolume` が返すボリュームの必要な分）。 */
export interface SeriesVolume {
  data: Float32Array;
  dims: [number, number, number];
  indexToWorld: number[];
  worldToIndex: number[];
  frameOfReferenceUid: string | null;
  modality: string;
  unit: string;
  seriesUid: string;
  studyUid: string;
}

/** 多角形の頂点が 1 つのスライス面に乗っているとみなす幅 mm（座標の桁落ちの分）。 */
const PLANE_TOLERANCE_MM = 0.01;
/** ボクセルの外縁（中心から 0.5）。浮動小数の誤差ぶんだけ広げる。 */
const EDGE = 0.5 + 1e-6;

const toIndex = (m: number[], p: readonly number[]): Vec3 =>
  [0, 4, 8].map((r) => m[r] * p[0] + m[r + 1] * p[1] + m[r + 2] * p[2] + m[r + 3]) as Vec3;

export function assertSeriesRoiSet(set: SeriesRoiSet): void {
  if (!set?.frameOfReferenceUid) throw new Error("roiTable: frameOfReferenceUid is required");
  if (!Array.isArray(set.rois) || !set.rois.length) throw new Error("roiTable: rois is empty");
  const vec = (v: unknown) => Array.isArray(v) && v.length === 3 && v.every((x) => Number.isFinite(x));
  const names = new Set<string>();
  for (const roi of set.rois) {
    if (!roi?.name || names.has(roi.name)) throw new Error("roiTable: every ROI needs a unique name");
    names.add(roi.name);
    const valid =
      roi.shape === "polygon"
        ? Array.isArray(roi.verticesLps) && roi.verticesLps.length >= 3 && roi.verticesLps.every(vec)
        : (roi.shape === "box" || roi.shape === "ellipsoid") && vec(roi.center) && vec(roi.size) && roi.size.every((s) => s > 0);
    if (!valid) throw new Error(`roiTable: invalid ROI "${roi.name}"`);
  }
}

type Measured = { values: Float32Array; sliceOffsetMm: number | null } | { reason: SeriesRoiReason; sliceOffsetMm: number | null };

function measureSolid(v: SeriesVolume, roi: Extract<SeriesRoi, { shape: "box" | "ellipsoid" }>): Measured {
  const w = v.worldToIndex;
  const c = toIndex(w, roi.center);
  const half = roi.size.map((s) => s / 2);
  // index の各軸方向に ROI が広がる幅。
  const reach = [0, 4, 8].map((r) => {
    const terms = half.map((h, i) => Math.abs(w[r + i]) * h);
    return roi.shape === "box" ? terms[0] + terms[1] + terms[2] : Math.hypot(...terms);
  });
  const none = { sliceOffsetMm: null };
  if (reach.some((r, a) => c[a] + r < -EDGE || c[a] - r > v.dims[a] - 1 + EDGE)) return { reason: "outside-volume", ...none };
  if (reach.some((r, a) => c[a] - r < -EDGE || c[a] + r > v.dims[a] - 1 + EDGE)) return { reason: "partly-outside", ...none };

  const from = reach.map((r, a) => Math.max(0, Math.floor(c[a] - r)));
  const to = reach.map((r, a) => Math.min(v.dims[a] - 1, Math.ceil(c[a] + r)));
  const m = v.indexToWorld;
  const [nx, ny] = v.dims;
  const values: number[] = [];
  for (let k = from[2]; k <= to[2]; k++) {
    for (let j = from[1]; j <= to[1]; j++) {
      for (let i = from[0]; i <= to[0]; i++) {
        const p = [0, 4, 8].map((r) => m[r] * i + m[r + 1] * j + m[r + 2] * k + m[r + 3]) as Vec3;
        if (containsPoint(roi, p)) values.push(v.data[(k * ny + j) * nx + i]);
      }
    }
  }
  return values.length ? { values: Float32Array.from(values), ...none } : { reason: "no-voxels", ...none };
}

function measurePolygon(v: SeriesVolume, verticesLps: Vec3[]): Measured {
  const w = v.worldToIndex;
  const points = verticesLps.map((p) => toIndex(w, p));
  /** 隣り合うスライス面の距離 mm。 */
  const planeStep = 1 / Math.hypot(w[8], w[9], w[10]);
  const ks = points.map((p) => p[2]);
  if ((Math.max(...ks) - Math.min(...ks)) * planeStep > PLANE_TOLERANCE_MM) return { reason: "oblique-plane", sliceOffsetMm: null };
  const mean = ks.reduce((a, b) => a + b, 0) / ks.length;
  const [nx, ny, nz] = v.dims;
  if (mean < -EDGE || mean > nz - 1 + EDGE) return { reason: "outside-volume", sliceOffsetMm: null };
  const k = Math.min(nz - 1, Math.max(0, Math.round(mean)));
  const sliceOffsetMm = Math.abs(mean - k) * planeStep;

  const inside = [0, 1].map((a) => points.map((p) => p[a] >= -EDGE && p[a] <= v.dims[a] - 1 + EDGE));
  const allInside = inside[0].every(Boolean) && inside[1].every(Boolean);
  if (!allInside) {
    const misses = [0, 1].some(
      (a) => Math.max(...points.map((p) => p[a])) < -EDGE || Math.min(...points.map((p) => p[a])) > v.dims[a] - 1 + EDGE,
    );
    return { reason: misses ? "outside-volume" : "partly-outside", sliceOffsetMm };
  }
  // ROI 統計の画素座標は画素の左上隅が原点（中心は +0.5）。
  const mesh = { pointsPx: points.map((p) => [p[0] + 0.5, p[1] + 0.5] as const), closed: true };
  const slice = v.data.subarray(k * nx * ny, (k + 1) * nx * ny);
  const indices = sampleInsideMeshIndices(mesh, slice, nx, ny);
  if (!indices.length) return { reason: "no-voxels", sliceOffsetMm };
  return { values: Float32Array.from(indices, (n) => slice[n]), sliceOffsetMm };
}

/** 読めたシリーズ 1 本分の行。座標系が違えば、どの ROI も値を作らない。 */
export function measureRoisInVolume(volume: SeriesVolume, set: SeriesRoiSet, seriesIndex: number): SeriesRoiRow[] {
  const sameFrame = volume.frameOfReferenceUid === set.frameOfReferenceUid;
  return set.rois.map((roi) => {
    const row = {
      seriesIndex,
      seriesUid: volume.seriesUid,
      studyUid: volume.studyUid,
      modality: volume.modality,
      unit: volume.unit,
      roiName: roi.name,
    };
    const measured: Measured = !sameFrame
      ? { reason: "frame-of-reference", sliceOffsetMm: null }
      : roi.shape === "polygon"
        ? measurePolygon(volume, roi.verticesLps)
        : measureSolid(volume, roi);
    const { sliceOffsetMm } = measured;
    if ("reason" in measured) return { ...row, stats: null, reason: measured.reason, sliceOffsetMm };
    const stats = summarizeValues(measured.values, volume.unit);
    return { ...row, stats, reason: stats ? null : "no-values", sliceOffsetMm };
  });
}
