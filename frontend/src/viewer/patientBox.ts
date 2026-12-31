/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 患者座標（LPS mm）の箱。中心・大きさ・3 本の向きで 1 つ持ち、ボクセル番号は写すときだけ出す。
 * 描画ライブラリには依存しない。
 */
import { voxelToWorld, worldToVoxel, type VolumeGeom } from "./labelVolume";

export type Vec = [number, number, number];

export interface PatientBox {
  center: Vec;
  /** 各軸の長さ（mm、> 0）。 */
  size: Vec;
  /** 直交する単位ベクトル 3 本（LPS）。 */
  axes: [Vec, Vec, Vec];
  frameOfReferenceUid: string | null;
}

export type ContinuousPlanes = [number, number, number, number, number, number];

export type BoxExtent =
  | {
      ok: true;
      /** [i0, i1, j0, j1, k0, k1]（両端を含む）。 */
      extent: ContinuousPlanes;
      /** ボリュームの外まで出ていて端で止めた面（extent と同じ並び）。 */
      clamped: boolean[];
    }
  | { ok: false; reason: "invalid" | "axes" | "empty" };

/** index → world → index の往復の丸めを吸う幅（voxel）。 */
const EDGE = 1e-6;

const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const column = (geom: VolumeGeom, a: number): Vec => [geom.direction[a], geom.direction[3 + a], geom.direction[6 + a]];

export function validateBox(box: PatientBox): boolean {
  if (![...box.center, ...box.size, ...box.axes.flat()].every(Number.isFinite)) return false;
  if (!box.size.every((s) => s > 0)) return false;
  return box.axes.every((u, a) => box.axes.every((v, b) => Math.abs(dot(u, v) - (a === b ? 1 : 0)) < 1e-6));
}

export const boxVolumeMm3 = (box: PatientBox): number => box.size[0] * box.size[1] * box.size[2];

/** ボリューム全体の箱。大きさは各軸の両端のボクセル中心の間の長さ。 */
export function boxFromGeom(geom: VolumeGeom, frameOfReferenceUid: string | null): PatientBox {
  const n = geom.dims;
  return {
    center: voxelToWorld(geom, (n[0] - 1) / 2, (n[1] - 1) / 2, (n[2] - 1) / 2) as Vec,
    size: [0, 1, 2].map((a) => (n[a] - 1) * geom.spacing[a]) as Vec,
    axes: [column(geom, 0), column(geom, 1), column(geom, 2)],
    frameOfReferenceUid,
  };
}

/**
 * ずれを許す角。角 θ のずれで端のボクセルの位置が半ボクセル未満しか動かない大きさ
 * （θ = 最小の間隔 / (2 × 対角の長さ)）。
 */
export function axisToleranceRad(geom: VolumeGeom): number {
  const diagonal = Math.hypot(...[0, 1, 2].map((a) => (geom.dims[a] - 1) * geom.spacing[a]));
  return diagonal > 0 ? Math.min(...geom.spacing) / (2 * diagonal) : 0;
}

/** 箱の各軸が、ボリュームのどの軸に沿うか。揃っていなければ null。 */
function sizePerVolumeAxis(box: PatientBox, geom: VolumeGeom): Vec | null {
  const limit = Math.cos(Math.max(axisToleranceRad(geom), 1e-6));
  const out: Array<number | null> = [null, null, null];
  for (let b = 0; b < 3; b++) {
    const a = [0, 1, 2].find((v) => Math.abs(dot(box.axes[b], column(geom, v))) >= limit);
    if (a === undefined || out[a] !== null) return null;
    out[a] = box.size[b];
  }
  return out as Vec;
}

/** 箱 → 連続の添字の 6 値（丸めない）。 */
export function boxToContinuousPlanes(box: PatientBox, geom: VolumeGeom): ContinuousPlanes | null {
  const size = validateBox(box) ? sizePerVolumeAxis(box, geom) : null;
  if (!size) return null;
  const c = worldToVoxel(geom, box.center);
  return [0, 1, 2].flatMap((a) => {
    const half = size[a] / 2 / geom.spacing[a];
    return [c[a] - half, c[a] + half];
  }) as ContinuousPlanes;
}

/** 箱 → 中心が箱の内側にあるボクセルの範囲。 */
export function boxToExtent(box: PatientBox, geom: VolumeGeom): BoxExtent {
  if (!validateBox(box)) return { ok: false, reason: "invalid" };
  const planes = boxToContinuousPlanes(box, geom);
  if (!planes) return { ok: false, reason: "axes" };
  const extent: number[] = [];
  const clamped: boolean[] = [];
  for (let a = 0; a < 3; a++) {
    const lo = Math.ceil(planes[2 * a] - EDGE);
    const hi = Math.floor(planes[2 * a + 1] + EDGE);
    const max = geom.dims[a] - 1;
    if (lo > hi || lo > max || hi < 0) return { ok: false, reason: "empty" };
    extent.push(Math.max(lo, 0), Math.min(hi, max));
    clamped.push(planes[2 * a] < -EDGE, planes[2 * a + 1] > max + EDGE);
  }
  return { ok: true, extent: extent as ContinuousPlanes, clamped };
}

/** ドラッグした箱（連続の添字の 6 値）→ 箱。向きはボリュームの軸。 */
export function boxFromContinuousPlanes(planes: ContinuousPlanes, geom: VolumeGeom, frameOfReferenceUid: string | null): PatientBox {
  const mid = [0, 1, 2].map((a) => (planes[2 * a] + planes[2 * a + 1]) / 2);
  return {
    center: voxelToWorld(geom, mid[0], mid[1], mid[2]) as Vec,
    size: [0, 1, 2].map((a) => Math.abs(planes[2 * a + 1] - planes[2 * a]) * geom.spacing[a]) as Vec,
    axes: [column(geom, 0), column(geom, 1), column(geom, 2)],
    frameOfReferenceUid,
  };
}

/**
 * 切り抜きの範囲（添字）→ 3D テクスチャ座標の範囲。テクスチャ座標は (i + 0.5) / D（ボクセル中心）。
 * ボリュームの端にある面は 0・1 のまま（切り抜いていないときの見え方を変えない）。
 */
export function extentToTexClip(extent: ReadonlyArray<number>, dims: ReadonlyArray<number>): { min: Vec; max: Vec } {
  const min = [0, 1, 2].map((a) => (extent[2 * a] <= 0 ? 0 : (extent[2 * a] + 0.5) / dims[a])) as Vec;
  const max = [0, 1, 2].map((a) => (extent[2 * a + 1] >= dims[a] - 1 ? 1 : (extent[2 * a + 1] + 0.5) / dims[a])) as Vec;
  return { min, max };
}
