/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 表面表示のための切り出し。等値面はボリューム全体で作ると三角形が多すぎる（胸部 CT の空気の境目は、皮膚と肺の全部に出る）ので、
 * 経路のまわりだけを切り出して作る。内視鏡から見えるのは経路の近くだけなので、絵は変わらない。
 */
import type { SurfaceGeom } from "../viewer/thresholdSurface";
import type { ResliceVolume, Vec3 } from "../viewer/reslice";

/**
 * 経路から、この距離までを切り出す（mm）。管腔の半径の上限（拡張した大腸で 40〜45 mm ほど）に壁の厚みを足した大きさ。
 * これより太い管腔では、表面表示は遠くの壁が欠ける（ボリューム表示は欠けない）。
 */
export const SURFACE_MARGIN_MM = 50;
/** 切り出しの箱を、この画素数の倍数へ外側に丸める（点を少し動かすたびに箱が変わって、面を作り直すのを避ける）。 */
export const SURFACE_BOX_STEP = 16;

export interface IndexBox {
  /** 各軸の最小・最大の添字（両端を含む）。 */
  lo: [number, number, number];
  hi: [number, number, number];
}

/** 経路の点（患者座標）を囲み、余白を足した、添字の箱。経路がボリュームの外なら null。 */
export function boxAroundPath(vol: ResliceVolume, samples: Vec3[], marginMm = SURFACE_MARGIN_MM, step = SURFACE_BOX_STEP): IndexBox | null {
  if (samples.length === 0) return null;
  const lo: [number, number, number] = [Infinity, Infinity, Infinity];
  const hi: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const p of samples) {
    const d = [p[0] - vol.origin[0], p[1] - vol.origin[1], p[2] - vol.origin[2]];
    for (let a = 0; a < 3; a++) {
      const idx = (d[0] * vol.direction[3 * a] + d[1] * vol.direction[3 * a + 1] + d[2] * vol.direction[3 * a + 2]) / vol.spacing[a];
      lo[a] = Math.min(lo[a], idx);
      hi[a] = Math.max(hi[a], idx);
    }
  }
  for (let a = 0; a < 3; a++) {
    const m = marginMm / vol.spacing[a];
    const n = vol.dimensions[a];
    lo[a] = Math.max(0, Math.floor((lo[a] - m) / step) * step);
    hi[a] = Math.min(n - 1, Math.ceil((hi[a] + m) / step) * step);
    if (!(hi[a] - lo[a] >= 1)) return null;
  }
  return { lo, hi };
}
export const boxKey = (b: IndexBox | null): string => (b ? `${b.lo.join(",")}:${b.hi.join(",")}` : "");

/** 箱の中の画素（コピー）と、その格子（患者座標。切り出しの原点は、箱の最初の画素の中心）。 */
export function cropVolume(vol: ResliceVolume, box: IndexBox): { data: Float32Array; geom: SurfaceGeom } {
  const [W, H] = vol.dimensions;
  const n: Vec3 = [box.hi[0] - box.lo[0] + 1, box.hi[1] - box.lo[1] + 1, box.hi[2] - box.lo[2] + 1];
  const data = new Float32Array(n[0] * n[1] * n[2]);
  let o = 0;
  for (let k = box.lo[2]; k <= box.hi[2]; k++)
    for (let j = box.lo[1]; j <= box.hi[1]; j++) {
      const base = (k * H + j) * W;
      for (let i = box.lo[0]; i <= box.hi[0]; i++) data[o++] = vol.data[base + i];
    }
  const d = vol.direction;
  const origin: Vec3 = [0, 1, 2].map((c) => vol.origin[c] + box.lo[0] * vol.spacing[0] * d[c] + box.lo[1] * vol.spacing[1] * d[3 + c] + box.lo[2] * vol.spacing[2] * d[6 + c]) as Vec3;
  // SurfaceGeom の direction は、列が i・j・k 軸（ResliceVolume は行が各軸）
  return { data, geom: { dims: n, spacing: [vol.spacing[0], vol.spacing[1], vol.spacing[2]], origin, direction: [d[0], d[3], d[6], d[1], d[4], d[7], d[2], d[5], d[8]] } };
}
