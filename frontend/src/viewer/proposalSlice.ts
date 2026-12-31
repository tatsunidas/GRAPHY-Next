/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 患者座標の輪郭を、どのスライスに置くかを決める純関数。全頂点が 1 枚のスライス面から
 * 半スライス間隔以内のときだけ置く（近いスライスへ黙って寄せない）。
 */
import type { LpsPoint } from "./patientGeometry";

export interface SlicePlane {
  /** 画像の左上の画素の中心（ImagePositionPatient）。 */
  ipp: LpsPoint;
  /** 単位法線。 */
  normal: LpsPoint;
}

export type SlicePlacement =
  | { ok: true; sliceIndex: number; maxDistanceMm: number }
  | { ok: false; reason: "not-finite" | "no-slice" | "off-slice" };

const distance = (p: LpsPoint, s: SlicePlane) =>
  Math.abs((p[0] - s.ipp[0]) * s.normal[0] + (p[1] - s.ipp[1]) * s.normal[1] + (p[2] - s.ipp[2]) * s.normal[2]);

/** `halfSpacingMm` はスライスが代表する厚みの半分。最も遠い頂点が最も近いスライスを選び、同じなら添字の小さい方。 */
export function placeOnSlice(points: ReadonlyArray<LpsPoint>, slices: ReadonlyArray<SlicePlane>, halfSpacingMm: number): SlicePlacement {
  if (!points.length || !points.every((p) => p.every(Number.isFinite))) return { ok: false, reason: "not-finite" };
  if (!slices.length || !(halfSpacingMm >= 0)) return { ok: false, reason: "no-slice" };
  let best = -1;
  let bestDistance = Infinity;
  for (let k = 0; k < slices.length; k++) {
    let far = 0;
    for (const p of points) far = Math.max(far, distance(p, slices[k]));
    if (far < bestDistance) {
      best = k;
      bestDistance = far;
    }
  }
  if (best < 0 || bestDistance > halfSpacingMm + 1e-6) return { ok: false, reason: "off-slice" };
  return { ok: true, sliceIndex: best, maxDistanceMm: bestDistance };
}
