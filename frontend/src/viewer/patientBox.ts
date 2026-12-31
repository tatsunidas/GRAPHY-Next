/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 患者座標（LPS mm）の箱。中心・大きさ・3 本の向きで 1 つ持ち、ボクセル番号は写すときだけ出す。
 * 描画ライブラリには依存しない。
 */
import { voxelToWorld, worldToVoxel, type VolumeGeom } from "./labelVolume";
import type { Grid } from "./gridResample";
import type { RegVolume } from "./regGeometry";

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

/*
 * 箱の大きさは外形（覆うボクセル数 × 間隔）で、切り出して保存する格子と同じ数え方。
 * 連続の添字の 6 値（切り抜きのハンドルの位置）は、両端のボクセル中心の位置＝外形の面の半ボクセル内側。
 */

/** ボリューム全体の箱。 */
export function boxFromGeom(geom: VolumeGeom, frameOfReferenceUid: string | null): PatientBox {
  const n = geom.dims;
  return {
    center: voxelToWorld(geom, (n[0] - 1) / 2, (n[1] - 1) / 2, (n[2] - 1) / 2) as Vec,
    size: [0, 1, 2].map((a) => n[a] * geom.spacing[a]) as Vec,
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
    return [c[a] - half + 0.5, c[a] + half - 0.5];
  }) as ContinuousPlanes;
}

/**
 * 箱 → 中心が箱の内側にあるボクセルの範囲。面の上に中心があるときは上の面だけ含める
 * （大きさが間隔の n 倍なら、どこに置いても n 個）。
 */
export function boxToExtent(box: PatientBox, geom: VolumeGeom): BoxExtent {
  if (!validateBox(box)) return { ok: false, reason: "invalid" };
  const planes = boxToContinuousPlanes(box, geom);
  if (!planes) return { ok: false, reason: "axes" };
  const extent: number[] = [];
  const clamped: boolean[] = [];
  for (let a = 0; a < 3; a++) {
    const lo = Math.floor(planes[2 * a] + 0.5 + EDGE);
    const hi = Math.floor(planes[2 * a + 1] + 0.5 + EDGE);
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
    size: [0, 1, 2].map((a) => (Math.abs(planes[2 * a + 1] - planes[2 * a]) + 1) * geom.spacing[a]) as Vec,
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

type Source = Pick<RegVolume, "indexToWorld" | "worldToIndex" | "dims" | "spacing">;

const unitColumn = (m: ArrayLike<number>, a: number): Vec => {
  const v: Vec = [m[a], m[4 + a], m[8 + a]];
  const n = Math.hypot(...v) || 1;
  return [v[0] / n, v[1] / n, v[2] / n];
};
const apply = (m: ArrayLike<number>, p: ReadonlyArray<number>): Vec =>
  [0, 1, 2].map((r) => m[4 * r] * p[0] + m[4 * r + 1] * p[1] + m[4 * r + 2] * p[2] + m[4 * r + 3]) as Vec;

/** 元のボリューム全体を覆う箱（大きさは外形＝点数 × 間隔）。3 本目の向きは列×行の法線。 */
export function boxFromVolume(src: Source, frameOfReferenceUid: string | null): PatientBox {
  const col = unitColumn(src.indexToWorld, 0);
  const row = unitColumn(src.indexToWorld, 1);
  const normal: Vec = [col[1] * row[2] - col[2] * row[1], col[2] * row[0] - col[0] * row[2], col[0] * row[1] - col[1] * row[0]];
  return {
    center: apply(src.indexToWorld, src.dims.map((n) => (n - 1) / 2)),
    size: src.dims.map((n, a) => n * src.spacing[a]) as Vec,
    axes: [col, row, normal],
    frameOfReferenceUid,
  };
}

/**
 * 箱 → 出力の格子。大きさは出力の外形（点数 = 大きさ / 間隔。割り切れなければ内側に切り捨て）、
 * 点の重心は箱の中心。`snapTo` の軸・間隔と一致するときは、元のボクセル中心に合わせて値が補間されないようにする。
 * 1 点も取れない軸があれば null。
 */
export function boxGrid(box: PatientBox, spacing: Vec, snapTo?: Source): (Grid & { snapped: boolean }) | null {
  if (!validateBox(box) || !spacing.every((s) => Number.isFinite(s) && s > 0)) return null;
  const dims = box.size.map((size, a) => {
    const q = size / spacing[a];
    return Math.abs(q - Math.round(q)) < 1e-6 ? Math.round(q) : Math.floor(q);
  }) as Vec;
  if (dims.some((n) => n < 1)) return null;
  const dirs = box.axes;
  let first = [0, 1, 2].map((r) =>
    box.center[r] - [0, 1, 2].reduce((sum, a) => sum + (dirs[a][r] * (dims[a] - 1) * spacing[a]) / 2, 0)) as Vec;
  const aligned =
    !!snapTo &&
    dirs.every((u, a) => [0, 1, 2].some((b) => Math.abs(dot(u, unitColumn(snapTo.indexToWorld, b))) > 1 - 1e-8 && Math.abs(spacing[a] - snapTo.spacing[b]) < 1e-4));
  if (aligned) first = apply(snapTo!.indexToWorld, apply(snapTo!.worldToIndex, first).map(Math.round));
  const indexToWorld = new Float64Array(16);
  const worldToIndex = new Float64Array(16);
  for (let a = 0; a < 3; a++) {
    for (let r = 0; r < 3; r++) {
      indexToWorld[r * 4 + a] = dirs[a][r] * spacing[a];
      worldToIndex[a * 4 + r] = dirs[a][r] / spacing[a];
    }
    indexToWorld[a * 4 + 3] = first[a];
    worldToIndex[a * 4 + 3] = -dot(dirs[a], first) / spacing[a];
  }
  indexToWorld[15] = 1;
  worldToIndex[15] = 1;
  return { dims: dims as [number, number, number], spacing: [...spacing], indexToWorld, worldToIndex, snapped: aligned };
}

/** 保存したシリーズの説明に残す、箱の数値。 */
export function describeBox(box: PatientBox): string {
  const f = (v: Vec, d: number) => v.map((x) => x.toFixed(d)).join(",");
  return `box center(LPS mm)=(${f(box.center, 4)}) size(mm)=(${f(box.size, 4)}) axes=(${box.axes.map((a) => f(a, 6)).join(";")})`;
}

/** 平面上の多角形（LPS）の面積重心。面積が無ければ頂点の平均。 */
export function polygonCentroid3d(points: ReadonlyArray<ReadonlyArray<number>>): Vec {
  const mean = [0, 1, 2].map((a) => points.reduce((s, p) => s + p[a], 0) / points.length) as Vec;
  const tri = points.map((p, i) => {
    const q = points[(i + 1) % points.length];
    const u = [0, 1, 2].map((a) => p[a] - mean[a]);
    const v = [0, 1, 2].map((a) => q[a] - mean[a]);
    return { n: [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]] as Vec, c: [0, 1, 2].map((a) => (mean[a] + p[a] + q[a]) / 3) as Vec };
  });
  const normal = [0, 1, 2].map((a) => tri.reduce((s, t) => s + t.n[a], 0)) as Vec;
  const total = tri.reduce((s, t) => s + dot(t.n, normal), 0);
  if (!(total > 1e-12)) return mean;
  return [0, 1, 2].map((a) => tri.reduce((s, t) => s + t.c[a] * dot(t.n, normal), 0) / total) as Vec;
}
