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
}

export interface SurfaceArrays {
  /** 患者 LPS mm、xyz 連続。 */
  points: Float32Array;
  /** 三角形の頂点添字、3 つずつ。 */
  tris: Uint32Array;
}

/** `labelVolumeToMesh` と同じ既定。 */
export const SURFACE_SMOOTH_ITERATIONS = 15;
const SURFACE_PASS_BAND = 0.1;

/** 面が 1 つも出ない（しきい値が値域の外・一様）ときは null。 */
export function buildThresholdSurface(
  data: ArrayLike<number>,
  geom: SurfaceGeom,
  opts: ThresholdSurfaceOptions,
  onProgress?: (p: number) => void,
): SurfaceArrays | null {
  const [nx, ny, nz] = geom.dims;
  if (nx * ny * nz !== data.length) return null;
  if (!Number.isFinite(opts.threshold)) return null;

  const local: Any = vtkImageData.newInstance();
  local.setDimensions(nx, ny, nz);
  local.setSpacing(geom.spacing[0], geom.spacing[1], geom.spacing[2]);
  // 型付き配列はそのまま使う（コピーしない）。vtk の MC は型を問わず添字で読む。
  const values = ArrayBuffer.isView(data) ? (data as Any) : Float32Array.from(data as ArrayLike<number>);
  local.getPointData().setScalars(vtkDataArray.newInstance({ numberOfComponents: 1, values }));
  onProgress?.(0.05);

  const mc: Any = vtkImageMarchingCubes.newInstance();
  mc.setInputData(local);
  mc.setContourValue(opts.threshold);
  mc.setComputeNormals(false);
  mc.setMergePoints(true);
  let pd: Any = mc.getOutputData();
  if (!pd || (pd.getNumberOfPoints?.() ?? 0) === 0) return null;
  onProgress?.(0.6);

  if (opts.smoothIterations > 0) {
    try {
      const smooth: Any = vtkWindowedSincPolyDataFilter.newInstance();
      smooth.setInputData(pd);
      smooth.setNumberOfIterations(opts.smoothIterations);
      smooth.setPassBand(SURFACE_PASS_BAND);
      smooth.setFeatureEdgeSmoothing(false);
      smooth.setBoundarySmoothing(true);
      const out = smooth.getOutputData();
      if (out && out.getNumberOfPoints?.() > 0) pd = out;
    } catch {
      /* 平滑化に失敗したら生の MC を使う（labelVolumeToMesh と同じ） */
    }
  }
  onProgress?.(0.85);

  const arrays = arraysFromPoly(pd);
  if (arrays.tris.length === 0) return null;
  transformToWorld(arrays.points, geom.origin, geom.direction);
  const out = opts.largestOnly ? keepLargestComponent(arrays) : arrays;
  onProgress?.(1);
  return out.tris.length === 0 ? null : out;
}

/** vtkPolyData → 配列（三角形のみ。MC の出力は三角形）。 */
export function arraysFromPoly(pd: Any): SurfaceArrays {
  const pts = pd.getPoints()?.getData() as ArrayLike<number> | undefined;
  const polys = pd.getPolys()?.getData() as ArrayLike<number> | undefined;
  const points = pts ? Float32Array.from(pts) : new Float32Array(0);
  const tris: number[] = [];
  if (polys) {
    let i = 0;
    while (i < polys.length) {
      const n = polys[i++];
      for (let k = 1; k < n - 1; k++) tris.push(polys[i], polys[i + k], polys[i + k + 1]);
      i += n;
    }
  }
  return { points, tris: Uint32Array.from(tris) };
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
export function surfaceFits(voxels: number, bytesPerVoxel: number, budgetMb: number): { fits: boolean; neededMb: number } {
  const neededMb = Math.ceil((voxels * bytesPerVoxel) / (1024 * 1024)) + SURFACE_HEADROOM_MB;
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
