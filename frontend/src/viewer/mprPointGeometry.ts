/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** MPR の断面に目印を出すかの判定。座標は患者 LPS（mm）。 */
import type { Vec3 } from "./mprMaskGeometry";

const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export interface VoxelGeometry {
  /** 列・行・奥行きの単位ベクトルを並べた 9 個。 */
  direction: ArrayLike<number>;
  spacing: ArrayLike<number>;
  dimensions: ArrayLike<number>;
}

/** 法線の向きの、1 断面ぶんの間隔（mm）。直交する向きならその軸の間隔。 */
export function stepAlong(g: Pick<VoxelGeometry, "direction" | "spacing">, normal: ArrayLike<number>): number {
  const len = Math.hypot(normal[0], normal[1], normal[2]);
  return Math.hypot(...[0, 1, 2].map((a) => (dot(Array.from(g.direction).slice(a * 3, a * 3 + 3), normal) / len) * g.spacing[a]));
}

/** 点が断面（焦点を通り法線に直交する面）から半断面の間隔以内か。 */
export function isOnSection(point: Vec3, focal: ArrayLike<number>, normal: ArrayLike<number>, step: number): boolean {
  const len = Math.hypot(normal[0], normal[1], normal[2]);
  if (!(len > 0) || !(step > 0)) return false;
  const d = dot([point[0] - focal[0], point[1] - focal[1], point[2] - focal[2]], normal) / len;
  return Math.abs(d) <= step / 2 + 1e-3;
}

/** 体積の中の点か（端のボクセルの外側半分までを含む）。 */
export function isInsideVolume(g: VoxelGeometry, origin: ArrayLike<number>, point: Vec3): boolean {
  const rel = [point[0] - origin[0], point[1] - origin[1], point[2] - origin[2]];
  return [0, 1, 2].every((a) => {
    const i = dot(Array.from(g.direction).slice(a * 3, a * 3 + 3), rel) / g.spacing[a];
    return i >= -0.5 && i <= g.dimensions[a] - 0.5;
  });
}
