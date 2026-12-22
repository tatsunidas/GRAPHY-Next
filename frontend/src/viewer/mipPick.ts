/** MIP の画の上の 1 点から、視線上で最も明るい所（患者 LPS mm）を選ぶ。 */
import type { Vec3 } from "./mprCrossPoint";

export interface MipPickRequest {
  ray: { origin: ArrayLike<number>; dir: ArrayLike<number> };
  /** その位置の値。ボリュームの外は null。 */
  sample: (p: Vec3) => number | null;
  /** 調べる範囲（ボリュームを含む球）。 */
  center: ArrayLike<number>;
  radiusMm: number;
  stepMm: number;
  /** 画で黒になる値。最大値がこれ以下なら、何も指していないとみなす。 */
  floor: number;
  /** 同じ明るさの区間が複数あるときは、この点に近いほうを取る。 */
  near: ArrayLike<number> | null;
}

/** 同じ最大値が続く区間は、その中央を返す。指す物が無ければ null。 */
export function pickMipPoint({ ray, sample, center, radiusMm, stepMm, floor, near }: MipPickRequest): Vec3 | null {
  const len = Math.hypot(ray.dir[0], ray.dir[1], ray.dir[2]);
  if (!(len > 0) || !(stepMm > 0) || !(radiusMm > 0)) return null;
  const d = [ray.dir[0] / len, ray.dir[1] / len, ray.dir[2] / len];
  const mid = [0, 1, 2].reduce((s, i) => s + (center[i] - ray.origin[i]) * d[i], 0);
  const at = (t: number): Vec3 => [ray.origin[0] + d[0] * t, ray.origin[1] + d[1] * t, ray.origin[2] + d[2] * t];
  const steps = Math.min(8192, Math.ceil((2 * radiusMm) / stepMm));
  const step = (2 * radiusMm) / steps;

  let max = -Infinity;
  let runs: [number, number][] = [];
  let inRun = false;
  for (let i = 0; i <= steps; i++) {
    const t = mid - radiusMm + step * i;
    const v = sample(at(t));
    if (v === null || !Number.isFinite(v) || v < max) {
      inRun = false;
      continue;
    }
    if (v > max) {
      max = v;
      runs = [[t, t]];
    } else if (inRun) {
      runs[runs.length - 1][1] = t;
    } else {
      runs.push([t, t]);
    }
    inRun = true;
  }
  if (!runs.length || !(max > floor)) return null;
  const points = runs.map(([a, b]) => at((a + b) / 2));
  if (!near) return points[0];
  const dist = (p: Vec3) => Math.hypot(p[0] - near[0], p[1] - near[1], p[2] - near[2]);
  return points.reduce((best, p) => (dist(p) < dist(best) ? p : best));
}
