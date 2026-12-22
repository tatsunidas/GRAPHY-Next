/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * しきい値の等値面（サーフェス）を、ボリュームの画素から直接作る純関数。
 *
 * ● 頂点は `roiMesh.labelVolumeToMesh` と同じ作法で患者座標 LPS mm にする:
 *   `vtkImageMarchingCubes` は direction を無視して `origin + index*spacing` で頂点を出すので、
 *   origin=0 / direction=I の局所 imageData で回し、出力 v(=index*spacing) を
 *   `world = origin + R·v`（R=IOP 由来 direction）へ後段変換する。
 * ● Web Worker からも主スレッドからも呼べるよう、入出力は配列だけ（DOM・vtk のオブジェクトを渡さない）。
 * ● 面は「画素 ≥ しきい値」の領域の境界。ボリュームの端に触れる領域は面が開く（キャップしない）。
 */
import vtkImageData from "@kitware/vtk.js/Common/DataModel/ImageData";
import vtkDataArray from "@kitware/vtk.js/Common/Core/DataArray";
import vtkPolyData from "@kitware/vtk.js/Common/DataModel/PolyData";
import vtkImageMarchingCubes from "@kitware/vtk.js/Filters/General/ImageMarchingCubes";
import vtkWindowedSincPolyDataFilter from "@kitware/vtk.js/Filters/General/WindowedSincPolyDataFilter";
import { resampleSlabs } from "./cinematicBudget";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
type V3 = [number, number, number];

export interface SurfaceGeom {
  dims: V3;
  spacing: V3;
  origin: V3;
  /** 行優先 3x3（列＝i,j,k 軸の LPS 方向）。 */
  direction: number[];
}

export interface ThresholdSurfaceOptions {
  /** 表示単位（HU・SUV など、ボリュームの画素と同じ単位）のしきい値。 */
  threshold: number;
  /** WindowedSinc の反復数（0 で無し）。 */
  smoothIterations: number;
  /** true なら、面積が最大の連結成分だけを残す。 */
  largestOnly: boolean;
  /** 三角形数の上限（既定 `SURFACE_TRIANGLES_MAX`）。超えたら `SurfaceTooManyError`。 */
  maxTriangles?: number;
  /** 画素を縮めてから面を作る（`downsampleForSurface`）。既定 1（元のまま）。 */
  resolution?: SurfaceResolution;
}

/** 面を作るときの解像度。2 は 1/2、4 は 1/4。 */
export type SurfaceResolution = 1 | 2 | 4;
export const SURFACE_RESOLUTIONS: SurfaceResolution[] = [1, 2, 4];

/**
 * 縮めた後の格子。画素の大きさを「最も細かい軸の resolution 倍」にそろえる（もともと粗い軸は必要以上に粗くしない）。
 * 箱は元の範囲全体を等分するので、新しい画素の中心は、元の添字で (j+0.5)×比 − 0.5 の位置になる。
 */
export function downsampledGeom(geom: SurfaceGeom, resolution: SurfaceResolution): SurfaceGeom {
  if (resolution === 1) return geom;
  const finest = Math.min(...geom.spacing);
  const dims = geom.dims.map((n, a) => {
    const factor = Math.max(1, Math.round((resolution * finest) / geom.spacing[a]));
    return Math.min(n, Math.max(2, Math.floor(n / factor)));
  }) as V3;
  const spacing = geom.spacing.map((s, a) => (s * geom.dims[a]) / dims[a]) as V3;
  const shift = geom.spacing.map((s, a) => ((geom.dims[a] / dims[a] - 1) / 2) * s);
  const d = geom.direction;
  const origin = geom.origin.map((o, r) => o + d[r * 3] * shift[0] + d[r * 3 + 1] * shift[1] + d[r * 3 + 2] * shift[2]) as V3;
  return { dims, spacing, origin, direction: d };
}

/** 画素を箱平均で縮める。値の単位は変わらない。 */
export function downsampleForSurface(
  data: ArrayLike<number>,
  geom: SurfaceGeom,
  resolution: SurfaceResolution,
): { data: ArrayLike<number>; geom: SurfaceGeom } {
  if (resolution === 1) return { data, geom };
  const out = downsampledGeom(geom, resolution);
  const [tx, ty, tz] = out.dims;
  const values = new Float32Array(tx * ty * tz);
  resampleSlabs(data, geom.dims, out.dims, 0, 1, (z, slab) => values.set(slab, z * tx * ty));
  return { data: values, geom: out };
}

export interface SurfaceArrays {
  /** 患者 LPS mm、xyz 連続。 */
  points: Float32Array;
  /** 三角形の頂点添字、3 つずつ。 */
  tris: Uint32Array;
}

/** 完成した面（Worker が数えた値つき。主スレッドで全三角形を走査しないため）。 */
export interface SurfaceResult extends SurfaceArrays {
  /** 閉じた面か（辺がちょうど 2 つの三角形に使われる）。開いた面は体積を出さない。 */
  closed: boolean;
  areaMm2: number;
}

/**
 * 1 面あたりの三角形数の上限。実データ（CT 512×512×1427・1 mm）の実測で、545 万・903 万の面は
 * 作成に 55〜95 秒かかり、表示側の追加も重かった。上限は、その手前（約 3 割）で止める目安。
 */
export const SURFACE_TRIANGLES_MAX = 3_000_000;

/** 三角形数が上限を超えた。面は作らない。 */
export class SurfaceTooManyError extends Error {
  readonly triangles: number;
  constructor(triangles: number) {
    super("too-many-triangles");
    this.name = "SurfaceTooManyError";
    this.triangles = triangles;
  }
}

/** `labelVolumeToMesh` と同じ既定。 */
export const SURFACE_SMOOTH_ITERATIONS = 15;
const SURFACE_PASS_BAND = 0.1;

/** 面が 1 つも出ない（しきい値が値域の外・一様）ときは null。三角形が上限を超えるときは `SurfaceTooManyError`。 */
export function buildThresholdSurface(
  source: ArrayLike<number>,
  sourceGeom: SurfaceGeom,
  opts: ThresholdSurfaceOptions,
  onProgress?: (p: number) => void,
): SurfaceResult | null {
  if (sourceGeom.dims[0] * sourceGeom.dims[1] * sourceGeom.dims[2] !== source.length) return null;
  if (!Number.isFinite(opts.threshold)) return null;
  const { data, geom } = downsampleForSurface(source, sourceGeom, opts.resolution ?? 1);
  const [nx, ny, nz] = geom.dims;

  const local: Any = vtkImageData.newInstance();
  local.setDimensions(nx, ny, nz);
  local.setSpacing(geom.spacing[0], geom.spacing[1], geom.spacing[2]);
  // 型付き配列はそのまま使う（コピーしない）。vtk の MC は型を問わず添字で読む。
  const values = ArrayBuffer.isView(data) ? (data as Any) : Float32Array.from(data as ArrayLike<number>);
  local.getPointData().setScalars(vtkDataArray.newInstance({ numberOfComponents: 1, values }));
  onProgress?.(0.05);

  const cap = opts.maxTriangles ?? SURFACE_TRIANGLES_MAX;
  // 三角形はしきい値をまたぐセルごとに 1 個以上出る。セル数が上限を超えるなら、面を作る前に止める
  // （「最大の連結成分だけ」は面を作ったあとの絞り込みなので、この場合は救えない）。
  // 大きすぎる面は、Marching Cubes の出力配列が作れず例外になる（実データで確認）。
  if (!opts.largestOnly) {
    const mixed = countMixedCells(values as ArrayLike<number>, geom.dims, opts.threshold, cap);
    if (mixed > cap) throw new SurfaceTooManyError(mixed);
  }
  const mc: Any = vtkImageMarchingCubes.newInstance();
  mc.setInputData(local);
  mc.setContourValue(opts.threshold);
  mc.setComputeNormals(false);
  mc.setMergePoints(true);
  let mcOut: Any;
  let arrays: SurfaceArrays;
  try {
    mcOut = mc.getOutputData();
    if (!mcOut || (mcOut.getNumberOfPoints?.() ?? 0) === 0) return null;
    onProgress?.(0.6);
    // 平滑化の前に配列へ移し、連結成分の絞り込みと上限の判定を済ませる（頂点の数が減ってから平滑化する）。
    // 平滑化は頂点の位置だけを動かし、三角形の添字は変えない。
    arrays = arraysFromPoly(mcOut);
  } catch (e) {
    // 配列の長さの限界を超えた（RangeError）。面が桁違いに大きいので「大きすぎる」として返す。
    if (e instanceof RangeError) throw new SurfaceTooManyError(countMixedCells(values as ArrayLike<number>, geom.dims, opts.threshold, Infinity));
    throw e;
  }
  if (arrays.tris.length === 0) return null;
  if (opts.largestOnly) arrays = keepLargestComponent(arrays);
  const nTri = arrays.tris.length / 3;
  if (nTri === 0) return null;
  if (nTri > cap) throw new SurfaceTooManyError(nTri);

  if (opts.smoothIterations > 0) {
    try {
      const smooth: Any = vtkWindowedSincPolyDataFilter.newInstance();
      smooth.setInputData(polyFromArrays(arrays));
      smooth.setNumberOfIterations(opts.smoothIterations);
      smooth.setPassBand(SURFACE_PASS_BAND);
      smooth.setFeatureEdgeSmoothing(false);
      smooth.setBoundarySmoothing(true);
      const out = smooth.getOutputData();
      const sp = out?.getPoints?.()?.getData() as ArrayLike<number> | undefined;
      if (sp && sp.length === arrays.points.length) arrays = { points: Float32Array.from(sp), tris: arrays.tris };
    } catch {
      /* 平滑化に失敗したら生の MC を使う（labelVolumeToMesh と同じ） */
    }
  }
  onProgress?.(0.85);

  transformToWorld(arrays.points, geom.origin, geom.direction);
  const result: SurfaceResult = { ...arrays, closed: isClosedSurface(arrays.tris), areaMm2: surfaceAreaMm2(arrays) };
  onProgress?.(1);
  return result;
}

/**
 * しきい値をまたぐセル（8 隅に「≥ しきい値」と「< しきい値」が混ざるセル）の数。
 * Marching Cubes はこのセルごとに 1〜5 個の三角形を出す。`stopAbove` を超えたら数えるのをやめて、その時点の値を返す。
 */
export function countMixedCells(data: ArrayLike<number>, dims: V3, threshold: number, stopAbove: number): number {
  const [nx, ny, nz] = dims;
  if (nx < 2 || ny < 2 || nz < 2) return 0;
  const plane = nx * ny;
  let lo = new Uint8Array(plane);
  let hi = new Uint8Array(plane);
  const fill = (dst: Uint8Array, k: number) => {
    const base = k * plane;
    for (let i = 0; i < plane; i++) dst[i] = data[base + i] >= threshold ? 1 : 0;
  };
  fill(lo, 0);
  let count = 0;
  for (let k = 0; k < nz - 1; k++) {
    fill(hi, k + 1);
    for (let j = 0; j < ny - 1; j++) {
      const r0 = j * nx;
      const r1 = r0 + nx;
      for (let i = 0; i < nx - 1; i++) {
        const sum = lo[r0 + i] + lo[r0 + i + 1] + lo[r1 + i] + lo[r1 + i + 1] + hi[r0 + i] + hi[r0 + i + 1] + hi[r1 + i] + hi[r1 + i + 1];
        if (sum > 0 && sum < 8) count++;
      }
    }
    if (count > stopAbove) return count;
    const t = lo; lo = hi; hi = t;
  }
  return count;
}

/**
 * 閉じた面か。全ての辺が、ちょうど 2 つの三角形に使われていれば閉じている（1 つだけの辺＝境界があれば開いている）。
 * 頂点が溶接済み（添字を共有）の面が対象（MC の出力は `mergePoints` 済み）。退化三角形（添字の重複）は数えない。
 * 辺のキーを Float64Array に詰めて並べ替える（Map・文字列を使わない。数百万三角形でも秒単位で終わる）。
 */
export function isClosedSurface(tris: Uint32Array): boolean {
  const nt = tris.length / 3;
  const keys = new Float64Array(nt * 3);
  let m = 0;
  for (let t = 0; t < tris.length; t += 3) {
    const a = tris[t], b = tris[t + 1], c = tris[t + 2];
    if (a === b || b === c || a === c) continue;
    keys[m++] = a < b ? a * EDGE_BASE + b : b * EDGE_BASE + a;
    keys[m++] = b < c ? b * EDGE_BASE + c : c * EDGE_BASE + b;
    keys[m++] = c < a ? c * EDGE_BASE + a : a * EDGE_BASE + c;
  }
  const used = keys.subarray(0, m);
  used.sort();
  for (let i = 0; i < m; ) {
    let j = i + 1;
    while (j < m && used[j] === used[i]) j++;
    if (j - i === 1) return false;
    i = j;
  }
  return true;
}
const EDGE_BASE = 0x4000000; // 2^26。添字が 2^26 未満なら a*BASE+b は 2^52 未満で厳密

/** vtkPolyData → 配列（三角形のみ。MC の出力は三角形）。 */
export function arraysFromPoly(pd: Any): SurfaceArrays {
  const pts = pd.getPoints()?.getData() as ArrayLike<number> | undefined;
  const polys = pd.getPolys()?.getData() as ArrayLike<number> | undefined;
  const points = pts ? Float32Array.from(pts) : new Float32Array(0);
  if (!polys) return { points, tris: new Uint32Array(0) };
  let count = 0;
  for (let i = 0; i < polys.length; i += polys[i] + 1) count += Math.max(0, polys[i] - 2);
  const tris = new Uint32Array(count * 3);
  let o = 0;
  for (let i = 0; i < polys.length; ) {
    const n = polys[i++];
    for (let k = 1; k < n - 1; k++) {
      tris[o++] = polys[i];
      tris[o++] = polys[i + k];
      tris[o++] = polys[i + k + 1];
    }
    i += n;
  }
  return { points, tris };
}

/** 配列 → vtkPolyData（シーンへ渡す用）。 */
export function polyFromArrays(a: SurfaceArrays): Any {
  const pd: Any = vtkPolyData.newInstance();
  pd.getPoints().setData(a.points, 3);
  const cells = new Uint32Array(a.tris.length / 3 * 4);
  for (let t = 0, c = 0; t < a.tris.length; t += 3) {
    cells[c++] = 3;
    cells[c++] = a.tris[t];
    cells[c++] = a.tris[t + 1];
    cells[c++] = a.tris[t + 2];
  }
  pd.getPolys().setData(cells);
  pd.modified();
  return pd;
}

/** local(index*spacing) → world(origin + R·v)。in-place。 */
export function transformToWorld(points: Float32Array, origin: V3, d: number[]): void {
  for (let i = 0; i < points.length; i += 3) {
    const vx = points[i], vy = points[i + 1], vz = points[i + 2];
    points[i] = origin[0] + d[0] * vx + d[1] * vy + d[2] * vz;
    points[i + 1] = origin[1] + d[3] * vx + d[4] * vy + d[5] * vz;
    points[i + 2] = origin[2] + d[6] * vx + d[7] * vy + d[8] * vz;
  }
}

/** 頂点を共有する三角形の連結成分のうち、面積が最大のものだけを残す。 */
export function keepLargestComponent(a: SurfaceArrays): SurfaceArrays {
  const np = a.points.length / 3;
  const parent = new Int32Array(np);
  for (let i = 0; i < np; i++) parent[i] = i;
  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const union = (x: number, y: number) => {
    const rx = find(x), ry = find(y);
    if (rx !== ry) parent[rx] = ry;
  };
  const nt = a.tris.length / 3;
  for (let t = 0; t < nt; t++) {
    union(a.tris[t * 3], a.tris[t * 3 + 1]);
    union(a.tris[t * 3], a.tris[t * 3 + 2]);
  }
  const area = new Float64Array(np);
  const P = a.points;
  for (let t = 0; t < nt; t++) {
    const i0 = a.tris[t * 3] * 3, i1 = a.tris[t * 3 + 1] * 3, i2 = a.tris[t * 3 + 2] * 3;
    const e1x = P[i1] - P[i0], e1y = P[i1 + 1] - P[i0 + 1], e1z = P[i1 + 2] - P[i0 + 2];
    const e2x = P[i2] - P[i0], e2y = P[i2 + 1] - P[i0 + 1], e2z = P[i2 + 2] - P[i0 + 2];
    area[find(a.tris[t * 3])] += 0.5 * Math.hypot(e1y * e2z - e1z * e2y, e1z * e2x - e1x * e2z, e1x * e2y - e1y * e2x);
  }
  let best = -1, bestArea = -1;
  for (let i = 0; i < np; i++) {
    if (parent[i] === i && area[i] > bestArea) {
      bestArea = area[i];
      best = i;
    }
  }
  if (best < 0) return { points: new Float32Array(0), tris: new Uint32Array(0) };
  // 残す三角形の頂点だけに詰め直す。
  const remap = new Int32Array(np).fill(-1);
  let nOut = 0;
  const keptTris: number[] = [];
  for (let t = 0; t < nt; t++) {
    if (find(a.tris[t * 3]) !== best) continue;
    for (let k = 0; k < 3; k++) {
      const v = a.tris[t * 3 + k];
      if (remap[v] < 0) remap[v] = nOut++;
      keptTris.push(remap[v]);
    }
  }
  const points = new Float32Array(nOut * 3);
  for (let v = 0; v < np; v++) {
    const r = remap[v];
    if (r >= 0) {
      points[r * 3] = P[v * 3];
      points[r * 3 + 1] = P[v * 3 + 1];
      points[r * 3 + 2] = P[v * 3 + 2];
    }
  }
  return { points, tris: Uint32Array.from(keptTris) };
}

/** 面の面積（mm²）。 */
export function surfaceAreaMm2(a: SurfaceArrays): number {
  const P = a.points;
  let s = 0;
  for (let t = 0; t < a.tris.length; t += 3) {
    const i0 = a.tris[t] * 3, i1 = a.tris[t + 1] * 3, i2 = a.tris[t + 2] * 3;
    const e1x = P[i1] - P[i0], e1y = P[i1 + 1] - P[i0 + 1], e1z = P[i1 + 2] - P[i0 + 2];
    const e2x = P[i2] - P[i0], e2y = P[i2 + 1] - P[i0 + 1], e2z = P[i2 + 2] - P[i0 + 2];
    s += Math.hypot(e1y * e2z - e1z * e2y, e1z * e2x - e1x * e2z, e1x * e2y - e1y * e2x);
  }
  return s / 2;
}

/** 面作成の追加メモリが予算に収まるか。Worker へ渡す画素のコピー＋面の置き場（固定の余裕・見積り）。 */
const SURFACE_HEADROOM_MB = 64;
export function surfaceFits(voxels: number, bytesPerVoxel: number, budgetMb: number, extraBytes = 0): { fits: boolean; neededMb: number } {
  const neededMb = Math.ceil((voxels * bytesPerVoxel + extraBytes) / (1024 * 1024)) + SURFACE_HEADROOM_MB;
  return { fits: neededMb <= budgetMb, neededMb };
}

/**
 * 面 1・面 2 の初期しきい値。いま見ている窓から決める（根拠のない固定の値を置かない）:
 * 面 1＝窓の中心、面 2＝窓の上端。値域の外に出るものは値域の端へ寄せる。
 */
export function defaultThresholds(center: number, width: number, range: [number, number]): [number, number] {
  const clamp = (v: number) => Math.min(range[1], Math.max(range[0], v));
  return [clamp(center), clamp(center + width / 2)];
}
