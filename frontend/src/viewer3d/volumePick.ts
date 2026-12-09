/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 合成表示（VR）で「画面に見えている所」を拾う。座標はすべて患者座標（mm）。
 *
 * <p>描画と同じ式で手前から不透明度を合成し、**そのレイの最終の不透明度の半分に達した深さ**を返す
 * （その画素に見えている光の、寄与の中央の深さ）。不透明な面ではほぼ面になり、薄い組織が積み重なって
 * 見えている所ではその組織の中になる。最終の不透明度が 1/255 未満（8 bit の画面で背景と区別できない）なら当たりなし。
 */
import { type VolumeGeom, voxelToWorld, worldToVoxel } from "../viewer/labelVolume";
import type { Ray } from "./measure3d";

type V3 = [number, number, number];

export interface ClipPlane {
  origin: V3;
  /** この向きの側が残る。 */
  normal: V3;
}

export interface VisibleClip {
  /** クロップ箱（index extent [i0,i1,j0,j1,k0,k1]）。 */
  extent?: readonly number[];
  /** 患者座標のクリップ面。 */
  planes?: readonly ClipPlane[];
}

export interface PickModel {
  /** 値 → 不透明度（単位長さあたり）。 */
  opacity: (value: number) => number;
  /** 描画の歩幅と、不透明度の単位長さ（mm）。 */
  sampleDistance: number;
  unitDistance: number;
  /** 勾配による不透明度の重み（使わなければ null）。 */
  gradient: { min: number; max: number } | null;
}

const TABLE = 1024;
const NOTHING = 1 / 255;
/** 描画がこれを超えたら打ち切って不透明とみなす値。 */
const OPAQUE = 0.99;

/** レイのうち、箱とクリップ面の内側にある区間（mm）。無ければ null。 */
export function visibleInterval(ray: Ray, geom: VolumeGeom, clip: VisibleClip = {}): { o: V3; d: V3; t0: number; t1: number } | null {
  const o = worldToVoxel(geom, ray.origin);
  const p1 = worldToVoxel(geom, [ray.origin[0] + ray.dir[0], ray.origin[1] + ray.dir[1], ray.origin[2] + ray.dir[2]]);
  const d: V3 = [p1[0] - o[0], p1[1] - o[1], p1[2] - o[2]];
  let t0 = 0;
  let t1 = Infinity;
  for (let a = 0; a < 3; a++) {
    const lo = (clip.extent ? Math.round(clip.extent[a * 2]) : 0) - 0.5;
    const hi = (clip.extent ? Math.round(clip.extent[a * 2 + 1]) : geom.dims[a] - 1) + 0.5;
    if (Math.abs(d[a]) < 1e-9) {
      if (o[a] < lo || o[a] > hi) return null;
      continue;
    }
    const x = (lo - o[a]) / d[a];
    const y = (hi - o[a]) / d[a];
    t0 = Math.max(t0, Math.min(x, y));
    t1 = Math.min(t1, Math.max(x, y));
  }
  for (const pl of clip.planes ?? []) {
    const n = pl.normal;
    const at = n[0] * (ray.origin[0] - pl.origin[0]) + n[1] * (ray.origin[1] - pl.origin[1]) + n[2] * (ray.origin[2] - pl.origin[2]);
    const along = n[0] * ray.dir[0] + n[1] * ray.dir[1] + n[2] * ray.dir[2];
    if (Math.abs(along) < 1e-9) {
      if (at < 0) return null;
    } else if (along > 0) t0 = Math.max(t0, -at / along);
    else t1 = Math.min(t1, -at / along);
  }
  return t0 < t1 && Number.isFinite(t1) ? { o, d, t0, t1 } : null;
}

export function pickVisibleDepth(
  ray: Ray,
  scalars: ArrayLike<number>,
  geom: VolumeGeom,
  dataRange: [number, number],
  model: PickModel,
  clip?: VisibleClip,
): V3 | null {
  const [nx, ny, nz] = geom.dims;
  const frame = nx * ny;
  if (!scalars || scalars.length < frame * nz) return null;
  const iv = visibleInterval(ray, geom, clip);
  if (!iv) return null;
  const step = model.sampleDistance > 0 ? model.sampleDistance : Math.min(...geom.spacing);
  const unit = model.unitDistance > 0 ? model.unitDistance : 1;

  const [dmin, dmax] = dataRange;
  const scale = (TABLE - 1) / (dmax - dmin || 1);
  const table = new Float32Array(TABLE);
  for (let i = 0; i < TABLE; i++) table[i] = 1 - Math.pow(1 - Math.min(1, Math.max(0, model.opacity(dmin + i / scale))), step / unit);

  const clampIndex = (v: number, n: number) => (v < 0 ? 0 : v > n - 1 ? n - 1 : v);
  // 描画と同じ線形補間
  const value = (x: number, y: number, z: number): number => {
    const cx = clampIndex(x, nx), cy = clampIndex(y, ny), cz = clampIndex(z, nz);
    const i = Math.floor(cx), j = Math.floor(cy), k = Math.floor(cz);
    const i1 = Math.min(i + 1, nx - 1), j1 = Math.min(j + 1, ny - 1), k1 = Math.min(k + 1, nz - 1);
    const fx = cx - i, fy = cy - j, fz = cz - k;
    const at = (a: number, b: number, c: number) => scalars[c * frame + b * nx + a];
    const lerp = (a: number, b: number, f: number) => a + (b - a) * f;
    return lerp(
      lerp(lerp(at(i, j, k), at(i1, j, k), fx), lerp(at(i, j1, k), at(i1, j1, k), fx), fy),
      lerp(lerp(at(i, j, k1), at(i1, j, k1), fx), lerp(at(i, j1, k1), at(i1, j1, k1), fx), fy),
      fz,
    );
  };

  // 打ち切るまでの累積を覚えて、最終値の半分の深さを後から求める
  const ts: number[] = [];
  const acc: number[] = [];
  let total = 0;
  for (let t = iv.t0 + step / 2; t < iv.t1; t += step) {
    const x = iv.o[0] + iv.d[0] * t, y = iv.o[1] + iv.d[1] * t, z = iv.o[2] + iv.d[2] * t;
    const n = (value(x, y, z) - dmin) * scale;
    let a = table[Math.round(n < 0 ? 0 : n > TABLE - 1 ? TABLE - 1 : n)];
    if (a > 0 && model.gradient) {
      const g = Math.hypot(
        (value(x + 1, y, z) - value(x - 1, y, z)) / geom.spacing[0],
        (value(x, y + 1, z) - value(x, y - 1, z)) / geom.spacing[1],
        (value(x, y, z + 1) - value(x, y, z - 1)) / geom.spacing[2],
      );
      a *= Math.min(1, Math.max(0, (g - model.gradient.min) / (model.gradient.max - model.gradient.min || 1)));
    }
    if (a <= 0) continue;
    total += (1 - total) * a;
    ts.push(t);
    acc.push(total);
    if (total > OPAQUE) {
      total = 1;
      break;
    }
  }
  if (total < NOTHING) return null;
  const hit = acc.findIndex((v) => v >= total / 2);
  const t = ts[hit < 0 ? ts.length - 1 : hit];
  return voxelToWorld(geom, iv.o[0] + iv.d[0] * t, iv.o[1] + iv.d[1] * t, iv.o[2] + iv.d[2] * t);
}
