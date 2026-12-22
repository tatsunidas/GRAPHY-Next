/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 断面の上での、経路の点の当たり判定と、点を挟み込む位置の決め方。純関数。 */
import type { PanelLayout } from "../viewer/orthoMpr";
import type { Vec3 } from "../viewer/reslice";

/** 点をつかめる距離（px）。 */
export const POINT_HIT_PX = 9;
/** 経路の線の上とみなす距離（px）。この中のダブルクリックは、その区間に点を挟む。 */
export const LINE_HIT_PX = 7;
/**
 * 「今の断面にある」とみなす深さ（mm）: スライス間隔の半分。つかめる点・塗りつぶして描く点・区間に挟む判定に使う。
 * これより広く取ると、断面に垂直な経路（軸位で気管を下る）で、隣の断面の点が同じ位置に重なって、次の点を置けない。
 */
export const nearDepthMm = (sliceStepMm: number): number => sliceStepMm / 2 + 1e-3;
/** 右ボタンのダブルクリックとみなす間隔（ms）と移動量（px）。 */
export const DBL_MS = 400;
export const DBL_PX = 6;

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
type ToCell = (w: Vec3) => [number, number];

/** 面からの距離（mm。符号つき）。 */
export const depthFrom = (layout: PanelLayout, center: Vec3, p: Vec3): number => dot(p, layout.normal) - dot(center, layout.normal);

/** セルの (x, y) の下の、今の断面にある（深さ nearMm 以内の）点の番号。重なっていれば、断面に近い方。無ければ -1。 */
export function hitPoint(points: Vec3[], toCell: ToCell, layout: PanelLayout, center: Vec3, x: number, y: number, nearMm: number, tol = POINT_HIT_PX): number {
  let best = -1;
  let bestDepth = Infinity;
  points.forEach((p, i) => {
    const [cx, cy] = toCell(p);
    if (Math.hypot(cx - x, cy - y) > tol) return;
    const d = Math.abs(depthFrom(layout, center, p));
    if (d > nearMm) return;
    if (d < bestDepth) {
      bestDepth = d;
      best = i;
    }
  });
  return best;
}

/**
 * 新しい点を挟む位置。区間（制御点を結ぶ線分）の途中で、その位置が今の断面にあり、線の上（tol px 以内）なら、その区間の後ろの点の番号。
 * どの区間にも当たらなければ null（末尾に足す）。
 */
export function insertIndex(points: Vec3[], toCell: ToCell, layout: PanelLayout, center: Vec3, x: number, y: number, nearMm: number, tol = LINE_HIT_PX): number | null {
  let best: number | null = null;
  let bestDist = Infinity;
  for (let i = 0; i + 1 < points.length; i++) {
    const [ax, ay] = toCell(points[i]);
    const [bx, by] = toCell(points[i + 1]);
    const vx = bx - ax;
    const vy = by - ay;
    const len2 = vx * vx + vy * vy;
    if (len2 < 1) continue; // 断面にほぼ垂直な区間（1 px 未満）には挟まない
    const t = ((x - ax) * vx + (y - ay) * vy) / len2;
    if (t <= 0 || t >= 1) continue; // 区間の端の外は、挟むのではなく末尾に足す
    const d = Math.hypot(ax + vx * t - x, ay + vy * t - y);
    if (d > tol || d >= bestDist) continue;
    // 線分のその位置の深さ（両端の深さの内分）が、断面に近いときだけ
    const da = depthFrom(layout, center, points[i]);
    const db = depthFrom(layout, center, points[i + 1]);
    if (Math.abs(da + (db - da) * t) > nearMm) continue;
    bestDist = d;
    best = i + 1;
  }
  return best;
}

/** 点を、その点の深さを保ったまま、面内でセルの (x, y) へ動かした位置。 */
export function moveInPlane(layout: PanelLayout, toWorldAtCenter: (x: number, y: number) => Vec3, center: Vec3, point: Vec3, x: number, y: number): Vec3 {
  const w = toWorldAtCenter(x, y);
  const k = depthFrom(layout, center, point);
  return [w[0] + layout.normal[0] * k, w[1] + layout.normal[1] * k, w[2] + layout.normal[2] * k];
}
