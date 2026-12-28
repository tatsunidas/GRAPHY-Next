/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 構造（患者座標 mm の閉じた輪郭の集まり）の中の線量の分布（DVH）。
 *
 * <p>数えるのは<b>線量格子の画素</b>で、中心が輪郭の内側にあるもの（偶奇の規則。穴と飛び地を扱える）。
 * 輪郭の各面は、面の間隔の厚みを持つ（面と面の間が 1 枚分より空いていれば、そこは空のまま）。
 * 補間はしない。中に画素が 1 つも無い構造の線量は「無い」（0 Gy ではない）。
 */
import { applyMat4, type RegVolume } from "../regGeometry";

type Vec3 = [number, number, number];

export interface DvhContour {
  /** x,y,z の並び（患者座標 mm）。 */
  points: ArrayLike<number>;
  /** 省略は CLOSED_PLANAR。閉じていない種別は数えない。 */
  geometricType?: string;
}

export interface DvhResult {
  voxels: number;
  volumeMm3: number;
  /** 構造が線量格子の外に出ている（体積も統計も、格子の中の分だけ）。 */
  partlyOutsideDose: boolean;
  /** 降順の線量。voxels が 0 なら空。 */
  doses: Float32Array;
  min: number | null;
  max: number | null;
  mean: number | null;
}

const CLOSED = new Set(["CLOSED_PLANAR", "CLOSEDPLANAR_XOR"]);
/** 同じ面とみなす距離 mm（ContourData の DS の桁丸め分）。 */
const SAME_PLANE_MM = 0.01;

interface Plane {
  w: number;
  /** 面内座標の多角形。 */
  polys: [number, number][][];
  bounds: [number, number, number, number];
}

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec3): Vec3 => {
  const l = Math.hypot(...a);
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** 多角形の頂点をすべて使った法線（Newell の方法。先頭 3 点が一直線でも決まる）。 */
function newell(p: ArrayLike<number>): Vec3 {
  const n: Vec3 = [0, 0, 0];
  const count = p.length / 3;
  for (let i = 0; i < count; i++) {
    const j = (i + 1) % count;
    n[0] += (p[3 * i + 1] - p[3 * j + 1]) * (p[3 * i + 2] + p[3 * j + 2]);
    n[1] += (p[3 * i + 2] - p[3 * j + 2]) * (p[3 * i] + p[3 * j]);
    n[2] += (p[3 * i] - p[3 * j]) * (p[3 * i + 1] + p[3 * j + 1]);
  }
  return n;
}

function insideEvenOdd(polys: Plane["polys"], x: number, y: number): boolean {
  let inside = false;
  for (const poly of polys) {
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i];
      const [xj, yj] = poly[j];
      if (yi > y !== yj > y && ((xj - xi) * (y - yi)) / (yj - yi) + xi > x) inside = !inside;
    }
  }
  return inside;
}

/**
 * @param sliceThicknessMm 輪郭の面が 1 枚だけのときの厚み（2 枚以上なら面の間隔の最小値を使う）。
 */
export function computeDvh(dose: RegVolume, contours: readonly DvhContour[], sliceThicknessMm?: number): DvhResult {
  const closed = contours.filter((c) => CLOSED.has(c.geometricType ?? "CLOSED_PLANAR") && c.points.length >= 9);
  const empty: DvhResult = { voxels: 0, volumeMm3: 0, partlyOutsideDose: false, doses: new Float32Array(0), min: null, max: null, mean: null };
  if (!closed.length) return empty;

  // 面の向きは、面積が最大の輪郭から決める（小さい輪郭は桁丸めの影響が大きい）。
  let normal: Vec3 = [0, 0, 0];
  for (const c of closed) {
    const n = newell(c.points);
    if (Math.hypot(...n) > Math.hypot(...normal)) normal = n;
  }
  if (!(Math.hypot(...normal) > 0)) return empty;
  normal = unit(normal);
  const helper: Vec3 = Math.abs(normal[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const u = unit(cross(helper, normal));
  const v = cross(normal, u);

  const planes: Plane[] = [];
  for (const c of closed) {
    const poly: [number, number][] = [];
    let w = 0;
    for (let i = 0; i < c.points.length; i += 3) {
      const p: Vec3 = [c.points[i], c.points[i + 1], c.points[i + 2]];
      poly.push([dot(p, u), dot(p, v)]);
      w += dot(p, normal);
    }
    w /= poly.length;
    let plane = planes.find((q) => Math.abs(q.w - w) <= SAME_PLANE_MM);
    if (!plane) planes.push((plane = { w, polys: [], bounds: [Infinity, Infinity, -Infinity, -Infinity] }));
    plane.polys.push(poly);
    for (const [x, y] of poly) {
      const b = plane.bounds;
      plane.bounds = [Math.min(b[0], x), Math.min(b[1], y), Math.max(b[2], x), Math.max(b[3], y)];
    }
  }
  planes.sort((a, b) => a.w - b.w);

  let thickness = Infinity;
  for (let i = 1; i < planes.length; i++) thickness = Math.min(thickness, planes[i].w - planes[i - 1].w);
  if (planes.length === 1) {
    if (!(sliceThicknessMm !== undefined && sliceThicknessMm > 0)) throw new Error("dvh: sliceThicknessMm is required for a single contour plane");
    thickness = sliceThicknessMm;
  }
  const half = thickness / 2;

  const [nx, ny, nz] = dose.dims;
  const world: Vec3 = [0, 0, 0];
  const found: number[] = [];
  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        applyMat4(dose.indexToWorld, i, j, k, world);
        const w = dot(world, normal);
        // 面の下端は含み、上端は含まない（隣り合う面が同じ画素を 2 回数えない）。
        const plane = planes.find((q) => w >= q.w - half && w < q.w + half);
        if (!plane) continue;
        const x = dot(world, u);
        const y = dot(world, v);
        const b = plane.bounds;
        if (x < b[0] || y < b[1] || x > b[2] || y > b[3]) continue;
        if (insideEvenOdd(plane.polys, x, y)) found.push(dose.data[(k * ny + j) * nx + i]);
      }
    }
  }

  let outside = false;
  const index: Vec3 = [0, 0, 0];
  for (const c of closed) {
    for (let i = 0; i < c.points.length && !outside; i += 3) {
      for (const side of [-half, half]) {
        applyMat4(dose.worldToIndex, c.points[i] + normal[0] * side, c.points[i + 1] + normal[1] * side, c.points[i + 2] + normal[2] * side, index);
        // 画素は中心から ±0.5 の範囲を占める。
        if (index.some((t, a) => t < -0.5 - 1e-6 || t > dose.dims[a] - 0.5 + 1e-6)) outside = true;
      }
    }
  }

  const doses = Float32Array.from(found).sort().reverse();
  let sum = 0;
  for (const d of doses) sum += d;
  const m = dose.indexToWorld;
  const columns: Vec3[] = [0, 1, 2].map((c) => [m[c], m[4 + c], m[8 + c]] as Vec3);
  const voxelMm3 = Math.abs(dot(columns[0], cross(columns[1], columns[2])));
  return {
    voxels: doses.length,
    volumeMm3: doses.length * voxelMm3,
    partlyOutsideDose: outside,
    doses,
    min: doses.length ? doses[doses.length - 1] : null,
    max: doses.length ? doses[0] : null,
    mean: doses.length ? sum / doses.length : null,
  };
}

/** D_x%: 線量の高い方から体積の x% が、少なくともこの線量を受ける。 */
export function doseAtVolumePercent(r: DvhResult, percent: number): number | null {
  if (!r.voxels || !(percent >= 0 && percent <= 100)) return null;
  // 掛けてから割る（0.07 * 100 のような丸めで 1 画素ずれないように）。
  const n = Math.max(1, Math.ceil((percent * r.voxels) / 100 - 1e-9));
  return r.doses[n - 1];
}

/** V_d: 線量 d 以上を受ける画素の数。 */
export function voxelsAtLeast(r: DvhResult, dose: number): number {
  let lo = 0;
  let hi = r.doses.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (r.doses[mid] >= dose) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** 累積 DVH の折れ線（線量、その線量以上の体積の割合 %）。線量は 0〜top を bins 等分。 */
export function cumulativeCurve(r: DvhResult, top: number, bins: number): [number, number][] {
  if (!r.voxels || !(top > 0)) return [];
  return Array.from({ length: bins + 1 }, (_, i) => {
    const d = (top * i) / bins;
    return [d, (voxelsAtLeast(r, d) * 100) / r.voxels];
  });
}
