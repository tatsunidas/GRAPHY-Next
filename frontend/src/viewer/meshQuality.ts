/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * できた面を後から整える（間引き・平滑化）。頂点は患者座標 LPS mm。
 *
 * <p>順序は 溶接 → 間引き → 平滑化。溶接が先なのは、STL は三角形ごとに頂点が重複していて、
 * そのままでは隣り合う三角形がつながらず、間引くと穴が開くため。間引きは meshoptimizer
 * （トポロジを保つ。目標まで減らせないことがあるので、結果の数を報告する）。
 */
import { MeshoptSimplifier } from "meshoptimizer/simplifier";
import vtkWindowedSincPolyDataFilter from "@kitware/vtk.js/Filters/General/WindowedSincPolyDataFilter";
import { cleanArrays } from "./meshClean";
import { arraysFromPoly, isClosedSurface, polyFromArrays, surfaceAreaMm2, SURFACE_SMOOTH_ITERATIONS, type SurfaceArrays } from "./thresholdSurface";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export type MeshSmoothing = "none" | "standard" | "strong";
export const MESH_SMOOTHINGS: readonly MeshSmoothing[] = ["none", "standard", "strong"];
export const SMOOTHING_ITERATIONS: Record<MeshSmoothing, number> = { none: 0, standard: SURFACE_SMOOTH_ITERATIONS, strong: 30 };
const PASS_BAND = 0.1;

export const DEFAULT_KEEP_PERCENT = 50;

export interface MeshQualityOptions {
  /** 残す三角形の割合（1〜100）。 */
  keepPercent: number;
  smoothing: MeshSmoothing;
}

export interface MeshStats {
  triangles: number;
  areaMm2: number;
  closed: boolean;
  /** 閉じた面だけ。 */
  volumeMm3?: number;
}

export interface MeshQualityResult extends SurfaceArrays {
  before: MeshStats;
  after: MeshStats;
}

/** バイナリ STL の大きさ（ヘッダ 80 ＋ 数 4 ＋ 三角形 50 バイト）。 */
export const stlBytes = (triangles: number): number => 84 + 50 * triangles;

export function meshStats(m: SurfaceArrays): MeshStats {
  const closed = m.tris.length > 0 && isClosedSurface(m.tris);
  const stats: MeshStats = { triangles: m.tris.length / 3, areaMm2: surfaceAreaMm2(m), closed };
  if (closed) stats.volumeMm3 = volumeMm3(m);
  return stats;
}

/** 発散定理。桁落ちを避けるため、最初の頂点を原点にして足す。 */
function volumeMm3({ points: p, tris }: SurfaceArrays): number {
  const ox = p[0], oy = p[1], oz = p[2];
  let v6 = 0;
  for (let t = 0; t < tris.length; t += 3) {
    const a = tris[t] * 3, b = tris[t + 1] * 3, c = tris[t + 2] * 3;
    const ax = p[a] - ox, ay = p[a + 1] - oy, az = p[a + 2] - oz;
    const bx = p[b] - ox, by = p[b + 1] - oy, bz = p[b + 2] - oz;
    const cx = p[c] - ox, cy = p[c + 1] - oy, cz = p[c + 2] - oz;
    v6 += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
  }
  return Math.abs(v6) / 6;
}

/** 使われている頂点だけに詰め直す。 */
function compact(points: Float32Array, tris: Uint32Array): SurfaceArrays {
  const map = new Int32Array(points.length / 3).fill(-1);
  const out = new Float32Array(points.length);
  const idx = new Uint32Array(tris.length);
  let n = 0;
  for (let i = 0; i < tris.length; i++) {
    const v = tris[i];
    if (map[v] === -1) {
      out[n * 3] = points[v * 3];
      out[n * 3 + 1] = points[v * 3 + 1];
      out[n * 3 + 2] = points[v * 3 + 2];
      map[v] = n++;
    }
    idx[i] = map[v];
  }
  return { points: out.slice(0, n * 3), tris: idx };
}

function smooth(m: SurfaceArrays, iterations: number): SurfaceArrays {
  const filter: Any = vtkWindowedSincPolyDataFilter.newInstance();
  filter.setInputData(polyFromArrays(m));
  filter.setNumberOfIterations(iterations);
  filter.setPassBand(PASS_BAND);
  filter.setFeatureEdgeSmoothing(false);
  filter.setBoundarySmoothing(true);
  const out = arraysFromPoly(filter.getOutputData());
  if (out.points.length !== m.points.length) throw new Error("smoothing failed");
  return { points: out.points, tris: m.tris };
}

/** 空（三角形が残らない）なら null。 */
export async function processMesh(
  input: SurfaceArrays,
  opts: MeshQualityOptions,
  onProgress?: (p: number) => void,
): Promise<MeshQualityResult | null> {
  const welded = cleanArrays(input.points, input.tris, undefined, true);
  if (welded.tris.length === 0) return null;
  const before = meshStats(welded);
  onProgress?.(0.3);

  let mesh: SurfaceArrays = welded;
  if (opts.keepPercent < 100) {
    await MeshoptSimplifier.ready;
    const target = Math.max(1, Math.floor((before.triangles * opts.keepPercent) / 100)) * 3;
    // 誤差の上限は実質なし（1＝面の大きさ相当）。割合の指定を優先する。
    const [tris] = MeshoptSimplifier.simplify(welded.tris, welded.points, 3, target, 1);
    if (tris.length === 0) return null;
    mesh = compact(welded.points, tris);
  }
  onProgress?.(0.65);

  const iterations = SMOOTHING_ITERATIONS[opts.smoothing];
  if (iterations > 0) mesh = smooth(mesh, iterations);
  onProgress?.(0.9);

  return { points: mesh.points, tris: mesh.tris, before, after: meshStats(mesh) };
}
