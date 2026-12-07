/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 3D 物体（ROI・メッシュ）の表面に、画像の値を頂点ごとに色で貼るための純ロジック。
 *
 * <p>値は**表示中のボリュームを頂点の位置（患者 LPS mm）で三線形に標本化**して得る。色の決め方は血管の色分け
 * （`vesselColorMap`）と同じ 1 本で、本体は値の意味を解釈しない（閾値・正常/異常の判定を持たない）。
 *
 * <h3>🔴 値が無い頂点は色を作らない</h3>
 * ボリュームの外は NaN にして、グレー（`vesselColorMap.NO_VALUE_RGB`）で描く。空気の値（0 など）で埋めると
 * 「外側が測れた」ように見える。
 */
import { worldToVoxel, type VolumeGeom } from "../viewer/labelVolume";

/** 値の供給元（表示中のボリューム）。`unit` は凡例に出す単位（校正済みなら SUV など）。 */
export interface SurfaceValueSource {
  scalars: ArrayLike<number>;
  geom: VolumeGeom;
  unit: string;
}

/** ボリュームの端の許容（voxel）。端の格子点ちょうどにある頂点（マスクが端のスライスに接する ROI）を外にしない。 */
const EDGE_EPS = 1e-4;

/**
 * 頂点（LPS mm・x,y,z の並び）ごとに値を標本化する（三線形）。ボリュームの外は NaN。
 *
 * <p>座標変換は `labelVolume.worldToVoxel`（向きは `VolumeGeom.direction` の列＝軸の約束どおり）に 1 本化する。
 * `reslice.makeWorldSampler` は使わない: 外側を NaN にすると、端の格子点ちょうど（重み 0 の隣が外）でも NaN×0＝NaN になり、
 * 端のスライスに接する ROI の頂点が「値なし」になる。ここでは端の内側へ寄せた隣で補間する。
 */
export function sampleSurfaceValues(points: ArrayLike<number>, src: SurfaceValueSource): Float32Array {
  const { geom, scalars } = src;
  const [nx, ny, nz] = geom.dims;
  const nxy = nx * ny;
  const n = Math.floor(points.length / 3);
  const out = new Float32Array(n);
  for (let p = 0; p < n; p++) {
    const [fi, fj, fk] = worldToVoxel(geom, [points[p * 3], points[p * 3 + 1], points[p * 3 + 2]]);
    if (
      !(fi >= -EDGE_EPS && fi <= nx - 1 + EDGE_EPS) ||
      !(fj >= -EDGE_EPS && fj <= ny - 1 + EDGE_EPS) ||
      !(fk >= -EDGE_EPS && fk <= nz - 1 + EDGE_EPS)
    ) {
      out[p] = NaN;
      continue;
    }
    const ci = Math.min(Math.max(fi, 0), nx - 1);
    const cj = Math.min(Math.max(fj, 0), ny - 1);
    const ck = Math.min(Math.max(fk, 0), nz - 1);
    const i0 = Math.min(Math.floor(ci), Math.max(nx - 2, 0));
    const j0 = Math.min(Math.floor(cj), Math.max(ny - 2, 0));
    const k0 = Math.min(Math.floor(ck), Math.max(nz - 2, 0));
    const i1 = Math.min(i0 + 1, nx - 1);
    const j1 = Math.min(j0 + 1, ny - 1);
    const k1 = Math.min(k0 + 1, nz - 1);
    const tx = ci - i0;
    const ty = cj - j0;
    const tz = ck - k0;
    const at = (i: number, j: number, k: number): number => scalars[k * nxy + j * nx + i];
    const c00 = at(i0, j0, k0) * (1 - tx) + at(i1, j0, k0) * tx;
    const c10 = at(i0, j1, k0) * (1 - tx) + at(i1, j1, k0) * tx;
    const c01 = at(i0, j0, k1) * (1 - tx) + at(i1, j0, k1) * tx;
    const c11 = at(i0, j1, k1) * (1 - tx) + at(i1, j1, k1) * tx;
    out[p] = (c00 * (1 - ty) + c10 * ty) * (1 - tz) + (c01 * (1 - ty) + c11 * ty) * tz;
  }
  return out;
}

/** 有限値の個数。 */
export function countFinite(values: ArrayLike<number>): number {
  let n = 0;
  for (let i = 0; i < values.length; i++) if (Number.isFinite(values[i])) n++;
  return n;
}

/**
 * 有限値の最小・最大（自動の範囲）。有限値が無い、または全部同じ値（色の幅が 0）なら null——
 * 退化した範囲で全点が同じ色になるより、「色を作れなかった」と分かる方がよい。
 */
export function autoRange(values: ArrayLike<number>): [number, number] | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (!Number.isFinite(v)) continue;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi === lo) return null;
  return [lo, hi];
}

/** 手入力の範囲として使えるか（有限で、下端 < 上端）。 */
export function isUsableRange(range: readonly [number, number]): boolean {
  return Number.isFinite(range[0]) && Number.isFinite(range[1]) && range[0] < range[1];
}
