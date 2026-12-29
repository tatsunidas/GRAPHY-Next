/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 閉じた輪郭の形の指標（純関数）。入力は **mm の 2D 座標**（画素は呼び出し側で mm に直してから渡す）。
 *
 * - 最大径: 最も遠い 2 点の距離。
 * - 最小幅: 輪郭を挟む平行な 2 本の直線の最小の間隔。凸包のどれかの辺に平行な対で達成される。
 * - 面積由来径 2√(A/π)、周囲長由来径 P/π。
 *
 * 自己交差した輪郭は面積が定まらないので、面積と面積由来径を出さない。
 */
import { isSelfIntersecting } from "./roiCreate";
import { computeCalipers, convexHull } from "./roiRead";

export interface ContourMetrics {
  areaMm2: number | null;
  perimeterMm: number;
  maxDiameterMm: number;
  minWidthMm: number;
  areaDiameterMm: number | null;
  perimeterDiameterMm: number;
  /** 最小幅 / 最大径。 */
  minWidthToMaxRatio: number;
  selfIntersecting: boolean;
}

export type ContourMetricsResult = ({ ok: true } & ContourMetrics) | { ok: false; error: "too-few-points" | "not-finite" | "degenerate" };

export function contourMetrics2D(pointsMm: ReadonlyArray<readonly [number, number]>): ContourMetricsResult {
  if (pointsMm.some((p) => !Number.isFinite(p[0]) || !Number.isFinite(p[1]))) return { ok: false, error: "not-finite" };
  // 連続する同じ点と、始点の繰り返しは 1 つにする（長さ 0 の辺は交差の判定を壊す）。
  const pts: [number, number][] = [];
  for (const p of pointsMm) {
    const last = pts[pts.length - 1];
    if (!last || last[0] !== p[0] || last[1] !== p[1]) pts.push([p[0], p[1]]);
  }
  if (pts.length > 1 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1]) pts.pop();
  if (pts.length < 3) return { ok: false, error: "too-few-points" };

  const hull = convexHull(pts);
  const caliper = computeCalipers(pts, 1, 1);
  if (hull.length < 3 || !caliper) return { ok: false, error: "degenerate" };

  let minWidth = Infinity;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    const ex = b[0] - a[0];
    const ey = b[1] - a[1];
    const len = Math.hypot(ex, ey);
    let far = 0;
    for (const p of hull) far = Math.max(far, Math.abs(ex * (p[1] - a[1]) - ey * (p[0] - a[0])) / len);
    minWidth = Math.min(minWidth, far);
  }

  let twice = 0;
  let perimeter = 0;
  const [ox, oy] = pts[0];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    // 原点を始点に移してから足す（患者座標のような大きな値でも桁が落ちないように）。
    twice += (a[0] - ox) * (b[1] - oy) - (b[0] - ox) * (a[1] - oy);
    perimeter += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  const selfIntersecting = isSelfIntersecting(pts);
  const area = selfIntersecting ? null : Math.abs(twice) / 2;

  return {
    ok: true,
    areaMm2: area,
    perimeterMm: perimeter,
    maxDiameterMm: caliper.longAxisMm,
    minWidthMm: minWidth,
    areaDiameterMm: area === null ? null : 2 * Math.sqrt(area / Math.PI),
    perimeterDiameterMm: perimeter / Math.PI,
    minWidthToMaxRatio: minWidth / caliper.longAxisMm,
    selfIntersecting,
  };
}
