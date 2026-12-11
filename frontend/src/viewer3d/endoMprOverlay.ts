/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 内視鏡の断面（軸位・冠状・矢状）に重ねる図形の計算。座標は患者 LPS・mm で持ち、
 * ここで面の画素へ写す。画素 i の中心は図の座標 i + 0.5。
 */
import { computePanelLayout, worldToPanelPixel, type OrthoAxis, type PanelLayout } from "../viewer/orthoMpr";
import type { ResliceVolume, Vec3 } from "../viewer/reslice";

export const ENDO_SECTION_AXES: OrthoAxis[] = ["axial", "coronal", "sagittal"];
/** 経路を濃く描く、断面からの距離（mm）。 */
export const PATH_NEAR_MM = 5;
/** 視線の矢印の長さ（図の長辺に対する割合）。 */
export const ARROW_FRACTION = 0.16;
/** 断面を描く画素の長辺の上限（再生に追従させるための間引き）。 */
export const MAX_SECTION_PX = 256;

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** 長辺が MAX_SECTION_PX を超えない面の割り付け。元のボクセル間隔より細かくはしない。 */
export function sectionLayout(vol: ResliceVolume, axis: OrthoAxis, maxPx = MAX_SECTION_PX): PanelLayout {
  const fine = computePanelLayout(vol, axis);
  const long = Math.max(fine.widthPx, fine.heightPx);
  if (long <= maxPx) return fine;
  return computePanelLayout(vol, axis, (fine.pxSpacing * (long - 1)) / (maxPx - 1));
}

/** 点の図の座標。 */
export function markerPoint(layout: PanelLayout, world: Vec3): [number, number] {
  const [x, y] = worldToPanelPixel(layout, world);
  return [x + 0.5, y + 0.5];
}

/** 視線の面内の成分。dx は右、dy は下が正。長さは 0（面に垂直）〜1（面内）。 */
export function viewArrow(layout: PanelLayout, forward: Vec3): { dx: number; dy: number } {
  return { dx: dot(forward, layout.rowDir), dy: dot(forward, layout.colDir) };
}

export interface PathRun {
  near: boolean;
  points: string;
}

/** 経路の折れ線。断面から PATH_NEAR_MM 以内の区間と、その外の区間に分ける（境の点は両方に入る）。 */
export function pathRuns(layout: PanelLayout, center: Vec3, path: Vec3[]): PathRun[] {
  const depth = dot(center, layout.normal);
  const runs: { near: boolean; pts: string[] }[] = [];
  for (const p of path) {
    const near = Math.abs(dot(p, layout.normal) - depth) <= PATH_NEAR_MM;
    const [x, y] = markerPoint(layout, p);
    const s = `${x.toFixed(2)},${y.toFixed(2)}`;
    const last = runs[runs.length - 1];
    if (last && last.near === near) last.pts.push(s);
    else {
      if (last) last.pts.push(s);
      runs.push({ near, pts: [s] });
    }
  }
  return runs.filter((r) => r.pts.length > 1).map((r) => ({ near: r.near, points: r.pts.join(" ") }));
}

const letter = (v: Vec3): string => {
  const a = v.map(Math.abs);
  const i = a[0] >= a[1] && a[0] >= a[2] ? 0 : a[1] >= a[2] ? 1 : 2;
  return (v[i] > 0 ? ["L", "P", "S"] : ["R", "A", "I"])[i];
};
const neg = (v: Vec3): Vec3 => [-v[0], -v[1], -v[2]];

/** 面の四辺の向きの文字。 */
export function orientationLetters(layout: PanelLayout): { left: string; right: string; top: string; bottom: string } {
  return { left: letter(neg(layout.rowDir)), right: letter(layout.rowDir), top: letter(neg(layout.colDir)), bottom: letter(layout.colDir) };
}

/** 画面で経路をつかめる距離（px）。 */
export const GRAB_PX = 12;
/** 視線の面内の成分がこれより小さいときは、面に垂直とみなす。 */
export const FLAT_VIEW = 0.3;

/** 画面の座標 → 図の座標。図は枠の中央に縦横比を保って収まる（SVG の xMidYMid meet と同じ）。 */
export function clientToSection(
  rect: { left: number; top: number; width: number; height: number },
  layout: PanelLayout,
  clientX: number,
  clientY: number,
): { x: number; y: number; scale: number } | null {
  const scale = Math.min(rect.width / layout.widthPx, rect.height / layout.heightPx);
  if (!(scale > 0)) return null;
  return {
    x: (clientX - rect.left - (rect.width - layout.widthPx * scale) / 2) / scale,
    y: (clientY - rect.top - (rect.height - layout.heightPx * scale) / 2) / scale,
    scale,
  };
}

/**
 * 図の点に対応する経路の位置（点列の中の番号）。面に投影した経路が tolerance（図の画素）以内に無ければ null。
 * 経路の別々の所が同じくらい近いときは、それぞれの一番近い点のうち、断面の深さに近いものを選ぶ。
 */
export function pickPathIndex(layout: PanelLayout, center: Vec3, path: Vec3[], x: number, y: number, tolerance: number): number | null {
  const near = path.map((p) => {
    const [px, py] = markerPoint(layout, p);
    return Math.hypot(px - x, py - y);
  });
  const best = Math.min(...near);
  if (!(best <= tolerance)) return null;
  const depth = dot(center, layout.normal);
  const gap = (i: number) => Math.abs(dot(path[i], layout.normal) - depth);
  let pick = -1;
  let run = -1;
  const close = () => {
    if (run >= 0 && (pick < 0 || gap(run) < gap(pick))) pick = run;
    run = -1;
  };
  for (let i = 0; i < path.length; i++) {
    if (near[i] > best + 1.5) close();
    // 面に垂直に走る所は図の上で 1 点になるので、深さで決める。
    else if (run < 0 || near[i] < near[run] - 1e-6 || (near[i] < near[run] + 1e-6 && gap(i) < gap(run))) run = i;
  }
  close();
  return pick;
}

/** 矢印のハンドルの位置。面に垂直に近いときは、印の少し外（右、または視線の面内の向き）に出す。 */
export function handlePoint(layout: PanelLayout, position: Vec3, forward: Vec3): [number, number] {
  const [mx, my] = markerPoint(layout, position);
  const a = viewArrow(layout, forward);
  const len = Math.max(layout.widthPx, layout.heightPx) * ARROW_FRACTION;
  const m = Math.hypot(a.dx, a.dy);
  if (m >= FLAT_VIEW) return [mx + a.dx * len, my + a.dy * len];
  const [ux, uy] = m > 1e-6 ? [a.dx / m, a.dy / m] : [1, 0];
  return [mx + ux * len * FLAT_VIEW, my + uy * len * FLAT_VIEW];
}

/**
 * 印から (dx, dy) の向きへ視線を回した向き。面に垂直な成分は保つ。
 * 面に垂直に近い視線は、面の中へ倒す。ドラッグ先が印の上のときは null。
 */
export function turnInPlane(layout: PanelLayout, forward: Vec3, dx: number, dy: number): Vec3 | null {
  const r = Math.hypot(dx, dy);
  if (!(r > 1e-6)) return null;
  const a = viewArrow(layout, forward);
  let inPlane = Math.hypot(a.dx, a.dy);
  let out = dot(forward, layout.normal);
  if (inPlane < FLAT_VIEW) {
    inPlane = 1;
    out = 0;
  }
  const cx = (dx / r) * inPlane;
  const cy = (dy / r) * inPlane;
  return [0, 1, 2].map((i) => layout.rowDir[i] * cx + layout.colDir[i] * cy + layout.normal[i] * out) as Vec3;
}
