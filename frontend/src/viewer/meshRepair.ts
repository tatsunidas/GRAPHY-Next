/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * メッシュ修復・検証（`fw/3d-viewer-design.md` §8.4, §15 #7）。旧 GRAPHY
 * `MeshRepairer`/`MeshValidator` の TS 移植。vtk.js 同梱版に `vtkCleanPolyData`/`vtkFeatureEdges` が
 * 無いため**自前 real-space 実装**で代替する（`mesh3d.ts` は編集せず `getMeshArrays` を read）。
 *
 * - **検証（`validateMesh`）**: 重複頂点（座標一致）・退化三角形（index 重複）・面積 0 の三角形・重複三角形・
 *   境界エッジ（1 三角形のみ＝穴/開口）・非多様体エッジ（3 三角形以上共有）・非参照頂点を診断。
 *   閉曲面（boundaryEdges=0）/多様体（nonManifoldEdges=0）判定を返す。
 * - **修復（`repairMesh`）**: 頂点溶接（tol 格子）→ 退化/重複三角形除去 → 非参照頂点圧縮 → 法線再計算。
 *   面積 0 でも 3 頂点が別々の三角形は残す（取り除くと隣との辺が合わず、閉じた面に穴が開く）。
 *   winding（面の向き）は元の頂点順を保持。新しい `vtkPolyData`（頂点は患者 LPS mm）を返す。
 *
 * 全て患者 LPS mm。表示≠確定計算の二層（設計 §3.2）に沿い、修復結果は新規メッシュとして扱う。
 */
import vtkPolyData from "@kitware/vtk.js/Common/DataModel/PolyData";
import { getMeshArrays } from "./mesh3d";
import { cleanArrays, defaultTolerance, weld } from "./meshClean";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** メッシュ検証レポート。 */
export interface MeshValidation {
  numPoints: number;
  numTriangles: number;
  /** 座標が一致し溶接可能な頂点の総数（= numPoints − ユニーク頂点数）。 */
  weldableVertices: number;
  /** 座標一致で 2 頂点以上が重なるグループ数。 */
  duplicateVertexGroups: number;
  /** 退化三角形（index 重複）の数。修復で取り除く。 */
  degenerateTriangles: number;
  /** 3 頂点は別々で面積がほぼ 0（一直線）の三角形の数。辺の集計に含め、修復でも残す。 */
  zeroAreaTriangles: number;
  /** 同一頂点集合の重複三角形の数（余剰分）。 */
  duplicateTriangles: number;
  /** 境界エッジ（1 三角形のみが使用＝穴/開口）の数。 */
  boundaryEdges: number;
  /** 非多様体エッジ（3 三角形以上が共有）の数。 */
  nonManifoldEdges: number;
  /** どの三角形にも使われない頂点の数。 */
  unreferencedVertices: number;
  /** 閉曲面か（境界エッジ 0）。 */
  isClosed: boolean;
  /** 多様体か（非多様体エッジ 0）。 */
  isManifold: boolean;
}

/** 修復オプション。 */
export interface RepairOptions {
  /** 頂点溶接の許容距離（mm）。既定は bbox 対角の 1e-6（最低 1e-4）。 */
  weldToleranceMm?: number;
}

/** 修復結果。 */
export interface RepairResult {
  polydata: Any;
  before: MeshValidation;
  after: MeshValidation;
  removedVertices: number;
  removedTriangles: number;
}

const edgeKey = (a: number, b: number): number => (a < b ? a * 0x4000000 + b : b * 0x4000000 + a);

/** 溶接後の頂点/三角形からエッジ・境界・非多様体を集計する共通処理。 */
function analyzeTopology(
  points: Float64Array,
  tris: Uint32Array,
  remap: Int32Array,
  uniqueCount: number,
): {
  degenerate: number;
  zeroArea: number;
  duplicateTri: number;
  boundaryEdges: number;
  nonManifoldEdges: number;
  unreferenced: number;
} {
  const edgeCount = new Map<number, number>();
  const triSet = new Set<string>();
  const referenced = new Uint8Array(uniqueCount);
  let degenerate = 0;
  let zeroArea = 0;
  let duplicateTri = 0;

  for (let t = 0; t < tris.length; t += 3) {
    const a = remap[tris[t]], b = remap[tris[t + 1]], c = remap[tris[t + 2]];
    if (a === b || b === c || a === c) {
      degenerate++;
      continue;
    }
    // 面積ほぼ 0（同一直線）は数えるだけ。辺は隣の三角形とつながっているので集計に含める。
    const a3 = tris[t] * 3, b3 = tris[t + 1] * 3, c3 = tris[t + 2] * 3;
    const e1x = points[b3] - points[a3], e1y = points[b3 + 1] - points[a3 + 1], e1z = points[b3 + 2] - points[a3 + 2];
    const e2x = points[c3] - points[a3], e2y = points[c3 + 1] - points[a3 + 1], e2z = points[c3 + 2] - points[a3 + 2];
    const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
    if (Math.hypot(nx, ny, nz) < 1e-12) zeroArea++;
    const sorted = [a, b, c].sort((p, q) => p - q);
    const tk = `${sorted[0]}_${sorted[1]}_${sorted[2]}`;
    if (triSet.has(tk)) {
      duplicateTri++;
      continue; // 重複面はエッジ集計に含めない
    }
    triSet.add(tk);
    referenced[a] = referenced[b] = referenced[c] = 1;
    for (const [u, w] of [[a, b], [b, c], [c, a]] as [number, number][]) {
      const k = edgeKey(u, w);
      edgeCount.set(k, (edgeCount.get(k) ?? 0) + 1);
    }
  }

  let boundaryEdges = 0, nonManifoldEdges = 0;
  for (const cnt of edgeCount.values()) {
    if (cnt === 1) boundaryEdges++;
    else if (cnt > 2) nonManifoldEdges++;
  }
  let unreferenced = 0;
  for (let i = 0; i < uniqueCount; i++) if (!referenced[i]) unreferenced++;

  return { degenerate, zeroArea, duplicateTri, boundaryEdges, nonManifoldEdges, unreferenced };
}

/** メッシュを検証（トポロジ診断）。 */
export function validateMesh(polydata: Any, weldToleranceMm?: number): MeshValidation {
  const { points, tris } = getMeshArrays(polydata);
  const n = points.length / 3;
  const nt = tris.length / 3;
  const tol = weldToleranceMm ?? defaultTolerance(points);
  const { remap, uniqueCount } = weld(points, tol);
  // 溶接グループ（>1 頂点）数。
  const groupSize = new Int32Array(uniqueCount);
  for (let i = 0; i < n; i++) groupSize[remap[i]]++;
  let duplicateVertexGroups = 0;
  for (let g = 0; g < uniqueCount; g++) if (groupSize[g] > 1) duplicateVertexGroups++;

  const topo = analyzeTopology(points, tris, remap, uniqueCount);
  return {
    numPoints: n,
    numTriangles: nt,
    weldableVertices: n - uniqueCount,
    duplicateVertexGroups,
    degenerateTriangles: topo.degenerate,
    zeroAreaTriangles: topo.zeroArea,
    duplicateTriangles: topo.duplicateTri,
    boundaryEdges: topo.boundaryEdges,
    nonManifoldEdges: topo.nonManifoldEdges,
    unreferencedVertices: topo.unreferenced,
    isClosed: topo.boundaryEdges === 0,
    isManifold: topo.nonManifoldEdges === 0,
  };
}

/**
 * メッシュを修復（頂点溶接・退化/重複三角形除去・非参照頂点圧縮・法線再計算）して新しい polydata を返す。
 * winding は元の頂点順（a,b,c）を保持する。
 */
export function repairMesh(polydata: Any, opts: RepairOptions = {}): RepairResult {
  const { points, tris } = getMeshArrays(polydata);
  const tol = opts.weldToleranceMm ?? defaultTolerance(points);
  const before = validateMesh(polydata, tol);

  const cleaned = cleanArrays(points, tris, tol);
  const polys = new Uint32Array((cleaned.tris.length / 3) * 4);
  for (let t = 0, o = 0; t < cleaned.tris.length; t += 3) {
    polys[o++] = 3;
    polys[o++] = cleaned.tris[t];
    polys[o++] = cleaned.tris[t + 1];
    polys[o++] = cleaned.tris[t + 2];
  }

  const pd: Any = vtkPolyData.newInstance();
  pd.getPoints().setData(cleaned.points, 3);
  pd.getPolys().setData(polys);
  const out = pd;

  const after = validateMesh(out, tol);
  return {
    polydata: out,
    before,
    after,
    removedVertices: before.numPoints - after.numPoints,
    removedTriangles: before.numTriangles - after.numTriangles,
  };
}
