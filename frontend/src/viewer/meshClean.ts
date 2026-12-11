/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 三角形メッシュの配列の掃除（頂点の溶接・退化と重複の三角形の除去・使わない頂点の圧縮）。vtk に依存しない（Worker でも使う）。 */

/** 頂点溶接マップ（tol 格子で量子化）。代表座標も返す。 */
export function weld(points: ArrayLike<number>, tol: number): { remap: Int32Array; reps: number[]; uniqueCount: number } {
  const inv = 1 / Math.max(tol, 1e-9);
  const map = new Map<string, number>();
  const n = points.length / 3;
  const remap = new Int32Array(n);
  const reps: number[] = [];
  let next = 0;
  for (let i = 0; i < n; i++) {
    const x = points[i * 3], y = points[i * 3 + 1], z = points[i * 3 + 2];
    const key = `${Math.round(x * inv)}_${Math.round(y * inv)}_${Math.round(z * inv)}`;
    let idx = map.get(key);
    if (idx === undefined) {
      idx = next++;
      map.set(key, idx);
      reps.push(x, y, z); // 最初に出現した座標を代表に
    }
    remap[i] = idx;
  }
  return { remap, reps, uniqueCount: next };
}

/** bbox 対角から既定溶接許容距離を決める。 */
export function defaultTolerance(points: ArrayLike<number>): number {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let p = 0; p < points.length; p += 3) {
    const x = points[p], y = points[p + 1], z = points[p + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  if (!Number.isFinite(minX)) return 1e-4;
  const diag = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ);
  return Math.max(1e-4, diag * 1e-6);
}

/** 掃除した配列を返す。面の向き（頂点の順）は変えない。 */
export function cleanArrays(
  points: ArrayLike<number>,
  tris: Uint32Array,
  weldToleranceMm?: number,
  /**
   * 3 頂点が別々で面積だけ 0 の三角形を残す。取り除くと隣との辺が合わなくなり、閉じた面に穴が開く
   * （STL の書き出し・マーチングキューブの面には、この三角形が含まれうる）。
   */
  keepZeroArea = false,
): { points: Float32Array; tris: Uint32Array } {
  const tol = weldToleranceMm ?? defaultTolerance(points);
  const { remap, reps, uniqueCount } = weld(points, tol);
  const triSet = new Set<string>();
  const used = new Int32Array(uniqueCount).fill(-1);
  const outPoints = new Float32Array(uniqueCount * 3);
  const outTris = new Uint32Array(tris.length);
  let nPoints = 0;
  let nIdx = 0;
  const mapUsed = (idx: number): number => {
    if (used[idx] === -1) {
      outPoints[nPoints * 3] = reps[idx * 3];
      outPoints[nPoints * 3 + 1] = reps[idx * 3 + 1];
      outPoints[nPoints * 3 + 2] = reps[idx * 3 + 2];
      used[idx] = nPoints++;
    }
    return used[idx];
  };
  for (let t = 0; t < tris.length; t += 3) {
    const a = remap[tris[t]], b = remap[tris[t + 1]], c = remap[tris[t + 2]];
    if (a === b || b === c || a === c) continue;
    const a3 = tris[t] * 3, b3 = tris[t + 1] * 3, c3 = tris[t + 2] * 3;
    const e1x = points[b3] - points[a3], e1y = points[b3 + 1] - points[a3 + 1], e1z = points[b3 + 2] - points[a3 + 2];
    const e2x = points[c3] - points[a3], e2y = points[c3 + 1] - points[a3 + 1], e2z = points[c3 + 2] - points[a3 + 2];
    const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
    if (!keepZeroArea && Math.hypot(nx, ny, nz) < 1e-12) continue;
    const sorted = [a, b, c].sort((p, q) => p - q);
    const key = `${sorted[0]}_${sorted[1]}_${sorted[2]}`;
    if (triSet.has(key)) continue;
    triSet.add(key);
    outTris[nIdx++] = mapUsed(a);
    outTris[nIdx++] = mapUsed(b);
    outTris[nIdx++] = mapUsed(c);
  }
  return { points: outPoints.slice(0, nPoints * 3), tris: outTris.slice(0, nIdx) };
}
