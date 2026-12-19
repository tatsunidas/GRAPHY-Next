/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * マスク（管の形の塗り）から、経路の制御点を作る。骨格化 → 枝のグラフ → いちばん長い道 → ならす → 間引く。
 *
 * 骨格はボクセルの中心をつないだ階段状の折れ線なので、そのまま経路にすると内視鏡のカメラが小刻みに揺れ、長さも長く出る。
 * 階段の周期（ボクセル 1〜2 個ぶん）より広く、管の曲がりよりは十分に狭い幅（ボクセルの最大の辺の 2 倍）でならしてから、
 * ならした線からのずれが 0.5 mm 以内になるように間引く（手で直せる点数にする）。
 */
import { douglasPeucker, extractCenterlineGraph } from "../viewer/centerlineGraph";
import type { LabelVolume } from "../viewer/labelVolume";
import type { Vec3 } from "../viewer/reslice";

/** 間引きの許すずれ（mm）。 */
export const MASK_PATH_TOLERANCE_MM = 0.5;
/** これより短い枝は、表面の凹凸から出たひげとして落とす（mm）。 */
export const MASK_PATH_PRUNE_MM = 5;

export type MaskPathResult = { ok: true; points: Vec3[]; lengthMm: number } | { ok: false; reason: "noCenterline" };

const d3 = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
export const polylineLength = (pts: Vec3[]): number => pts.reduce((s, p, i) => (i === 0 ? 0 : s + d3(p, pts[i - 1])), 0);

/** 折れ線を、弧長で等間隔（stepMm）に取り直す。両端は残す。 */
export function resamplePolyline(pts: Vec3[], stepMm: number): Vec3[] {
  const total = polylineLength(pts);
  if (pts.length < 2 || !(total > 0) || !(stepMm > 0)) return pts.map((p) => [p[0], p[1], p[2]] as Vec3);
  const n = Math.max(1, Math.round(total / stepMm));
  const out: Vec3[] = [];
  let seg = 0;
  let acc = 0; // seg の始点までの弧長
  for (let i = 0; i <= n; i++) {
    const target = (total * i) / n;
    while (seg < pts.length - 2 && acc + d3(pts[seg], pts[seg + 1]) < target) acc += d3(pts[seg], pts[++seg]);
    const len = d3(pts[seg], pts[seg + 1]);
    const t = len > 0 ? Math.min(1, Math.max(0, (target - acc) / len)) : 0;
    out.push([0, 1, 2].map((k) => pts[seg][k] + (pts[seg + 1][k] - pts[seg][k]) * t) as Vec3);
  }
  return out;
}

/**
 * 等間隔の折れ線を、前後 halfN 点の三角形の重みでならす。端に近い点は、届く範囲だけ（左右対称）でならすので、両端は動かない。
 */
export function smoothPolyline(pts: Vec3[], halfN: number): Vec3[] {
  if (halfN < 1) return pts.map((p) => [p[0], p[1], p[2]] as Vec3);
  return pts.map((_, i) => {
    const r = Math.min(halfN, i, pts.length - 1 - i);
    const acc: Vec3 = [0, 0, 0];
    let wsum = 0;
    for (let j = -r; j <= r; j++) {
      const w = r + 1 - Math.abs(j);
      for (let k = 0; k < 3; k++) acc[k] += pts[i + j][k] * w;
      wsum += w;
    }
    return [acc[0] / wsum, acc[1] / wsum, acc[2] / wsum] as Vec3;
  });
}

export function labelVolumeToPath(lv: LabelVolume): MaskPathResult {
  // 骨格の折れ線は、間引かずに受け取る（ならす前に間引くと、階段の角が残る）
  const graph = extractCenterlineGraph(lv, { simplifyEpsilonMm: 0, pruneMinLengthMm: MASK_PATH_PRUNE_MM });
  const cl = graph?.longestPath() ?? null;
  if (!cl || cl.size() < 2) return { ok: false, reason: "noCenterline" };
  const raw = cl.getControlPointsSnapshot().map((p) => [p[0], p[1], p[2]] as Vec3);
  const sp = lv.geom.spacing;
  const step = Math.min(sp[0], sp[1], sp[2]) / 2;
  const windowMm = 2 * Math.max(sp[0], sp[1], sp[2]);
  const smooth = smoothPolyline(resamplePolyline(raw, step), Math.round(windowMm / step));
  const points = douglasPeucker(smooth, MASK_PATH_TOLERANCE_MM);
  const lengthMm = polylineLength(points);
  if (points.length < 2 || !(lengthMm > 0)) return { ok: false, reason: "noCenterline" };
  return { ok: true, points, lengthMm };
}
