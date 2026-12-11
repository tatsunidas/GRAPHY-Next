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
