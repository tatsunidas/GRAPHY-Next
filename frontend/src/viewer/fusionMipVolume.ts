/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 前景を、下の画像の患者座標に置いた規則的な格子へ引き直す（最大値投影用）。
 * 格子の軸は、位置合わせが剛体なら前景の軸を回したものになるので、格子の点は前景のボクセルの中心に重なる。
 * 値は MPR の断面と同じ {@link foregroundValueAt} で引く。
 */
import { voxelToWorld, type VolumeGeom } from "./labelVolume";
import { foregroundValueAt, type SectionVolume } from "./mprFusionLayer";
import type { Vec3 } from "./mprMaskGeometry";
import type { WorldTransform } from "./regTransform";

/** 非剛体の位置合わせは一次式で表せないので、格子の外側へ足す余白 mm。 */
const NON_RIGID_MARGIN_MM = 20;

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec3): Vec3 => {
  const n = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / n, a[1] / n, a[2] / n];
};

/** 格子の点の数: 端から端までを覆う最小の数（ちょうど割り切れるときは端に点が乗る）。 */
export const gridCount = (length: number, step: number): number => Math.max(2, Math.ceil(length / step - 1e-6) + 1);

/** 前景の全ボクセルの中心を含む格子（下の画像の患者座標）。`xf` は下の画像 → 前景。 */
export function foregroundGrid(s: SectionVolume, xf: WorldTransform | null): VolumeGeom {
  const fg = s.volume;
  const r = fg.iop.slice(0, 3) as Vec3, c = fg.iop.slice(3, 6) as Vec3;
  const last = s.wPos.length - 1;
  const corners: Vec3[] = fg.slices.flatMap((sl) => [0, fg.cols - 1].flatMap((i) => [0, fg.rows - 1].map((j): Vec3 =>
    [0, 1, 2].map((k) => sl.ipp[k] + i * fg.pixelSpacingCol * r[k] + j * fg.pixelSpacingRow * c[k]) as Vec3)));
  // 位置合わせを、前景の中ほどの点のまわりの一次式 q = q0 + A(p - p0) で表し、逆に引く
  let back = (q: Vec3): Vec3 => q;
  let margin = 0;
  if (xf) {
    const p0: Vec3 = [0, 1, 2].map((k) => corners.reduce((a, q) => a + q[k], 0) / corners.length) as Vec3;
    const map = (p: Vec3): Vec3 => {
      const out: Vec3 = [0, 0, 0];
      xf.mapPoint(p[0], p[1], p[2], out);
      return out;
    };
    const q0 = map(p0);
    const col = [0, 1, 2].map((k) => {
      const p = [...p0] as Vec3;
      p[k] += 10;
      return sub(map(p), q0).map((v) => v / 10) as Vec3;
    });
    const rows = [cross(col[1], col[2]), cross(col[2], col[0]), cross(col[0], col[1])];
    const det = dot(col[0], rows[0]);
    if (Math.abs(det) > 1e-9) back = (q) => {
      const d = sub(q, q0);
      return [0, 1, 2].map((k) => p0[k] + dot(rows[k], d) / det) as Vec3;
    };
    if (xf.kind !== "linear") margin = NON_RIGID_MARGIN_MM;
  }
  const o = back([0, 0, 0]);
  const axisOf = (v: Vec3) => sub(back(v), o);
  const ar = axisOf(r), ac = axisOf(c);
  const x = unit(ar);
  const y = unit(sub(unit(ac), x.map((v) => v * dot(unit(ac), x)) as Vec3));
  const z = cross(x, y);
  // スライス間隔が不均一なら、どのスライスも飛ばさないように最小の間隔にそろえる
  let gap = Infinity;
  for (let i = 1; i <= last; i++) {
    const d = s.wPos[i] - s.wPos[i - 1];
    if (d > 1e-3 && d < gap) gap = d;
  }
  if (!Number.isFinite(gap)) gap = s.margin[0] * 2;
  const spacing: Vec3 = [fg.pixelSpacingCol * Math.hypot(...ar), fg.pixelSpacingRow * Math.hypot(...ac), gap];
  const local = corners.map(back).map((p) => [dot(p, x), dot(p, y), dot(p, z)]);
  const min = [0, 1, 2].map((k) => Math.min(...local.map((p) => p[k])) - margin);
  const max = [0, 1, 2].map((k) => Math.max(...local.map((p) => p[k])) + margin);
  const origin = [0, 1, 2].map((k) => min[0] * x[k] + min[1] * y[k] + min[2] * z[k]) as Vec3;
  return {
    dims: [0, 1, 2].map((k) => gridCount(max[k] - min[k], spacing[k])) as Vec3,
    spacing,
    origin,
    direction: [x[0], y[0], z[0], x[1], y[1], z[1], x[2], y[2], z[2]],
  };
}

/**
 * 格子の点の値（表示の単位）。前景の外は最小値で埋める（最大値投影に影響しない）。
 * 1 スライスごとに画面へ制御を返す。中止したら null。
 */
export async function resampleForeground(
  s: SectionVolume,
  xf: WorldTransform | null,
  scale: number,
  geom: VolumeGeom,
  stopped: () => boolean = () => false,
): Promise<{ values: Float32Array; min: number; max: number } | null> {
  const [nx, ny, nz] = geom.dims;
  const values = new Float32Array(nx * ny * nz);
  let min = Infinity, max = -Infinity;
  for (let k = 0; k < nz; k++) {
    if (k) await new Promise((resolve) => setTimeout(resolve, 0));
    if (stopped()) return null;
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const v = foregroundValueAt(s, voxelToWorld(geom, i, j, k), xf) * scale;
        values[k * nx * ny + j * nx + i] = v;
        if (v < min) min = v;
        if (v > max) max = v;
      }
    }
  }
  if (!(max >= min)) min = max = 0;
  for (let i = 0; i < values.length; i++) if (values[i] !== values[i]) values[i] = min;
  return { values, min, max };
}
