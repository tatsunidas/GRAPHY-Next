/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 仮想内視鏡ウィンドウの断面（1 面）の幾何。純関数。
 *
 * 座標は 3 つ: 患者座標（LPS mm）／面の画素（`orthoMpr` の PanelLayout。等方）／セル（表示先の CSS ピクセル）。
 * 患者座標 ↔ 面の画素は `orthoMpr` の線形写像だけを使う。ここは、面の画素 ↔ セル（拡大と平行移動）と、
 * スライス送り・表示範囲の制限を足す。
 */
import { panelPixelToWorld, worldToPanelPixel, volumeCorners, type PanelLayout } from "../viewer/orthoMpr";
import type { ResliceVolume, Vec3 } from "../viewer/reslice";

/** 面の画素 → セル: cell = panel × scale + (tx, ty)。 */
export interface PaneView {
  scale: number;
  tx: number;
  ty: number;
}

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** 面の全体がセルに収まり、中央に来る表示。 */
export function fitView(layout: PanelLayout, cellW: number, cellH: number): PaneView {
  const scale = Math.max(1e-6, Math.min(cellW / layout.widthPx, cellH / layout.heightPx));
  return { scale, tx: (cellW - layout.widthPx * scale) / 2, ty: (cellH - layout.heightPx * scale) / 2 };
}

export const cellToPanel = (v: PaneView, x: number, y: number): [number, number] => [(x - v.tx) / v.scale, (y - v.ty) / v.scale];
export const panelToCell = (v: PaneView, px: number, py: number): [number, number] => [px * v.scale + v.tx, py * v.scale + v.ty];

/** セルの位置 → 患者座標（面は center の深さを通る）。 */
export function cellToWorld(layout: PanelLayout, v: PaneView, center: Vec3, x: number, y: number): Vec3 {
  const [px, py] = cellToPanel(v, x, y);
  return panelPixelToWorld(layout, center, px, py);
}

/** 患者座標 → セルの位置（面へ正射影）。 */
export function worldToCell(layout: PanelLayout, v: PaneView, w: Vec3): [number, number] {
  const [px, py] = worldToPanelPixel(layout, w);
  return panelToCell(v, px, py);
}

export const MIN_ZOOM = 0.2;
export const MAX_ZOOM = 40;

/** セルの (x, y) の下の点を動かさずに、拡大率を factor 倍する。fit は全体表示の拡大率（上下限の基準）。 */
export function zoomAt(v: PaneView, x: number, y: number, factor: number, fitScale: number): PaneView {
  const scale = Math.min(fitScale * MAX_ZOOM, Math.max(fitScale * MIN_ZOOM, v.scale * factor));
  const k = scale / v.scale;
  return { scale, tx: x - (x - v.tx) * k, ty: y - (y - v.ty) * k };
}

export const panBy = (v: PaneView, dx: number, dy: number): PaneView => ({ scale: v.scale, tx: v.tx + dx, ty: v.ty + dy });

/** ボリュームの、方向 n の範囲（mm）。 */
export function extentAlong(vol: ResliceVolume, n: Vec3): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const c of volumeCorners(vol)) {
    const d = dot(c, n);
    if (d < lo) lo = d;
    if (d > hi) hi = d;
  }
  return [lo, hi];
}

/** 面の法線の向きの、スライス 1 枚分の送り（mm）。法線に最も近いボクセル軸の間隔。 */
export function sliceStepMm(vol: ResliceVolume, normal: Vec3): number {
  const d = vol.direction;
  let best = 0;
  let step = vol.spacing[0];
  for (let a = 0; a < 3; a++) {
    const c = Math.abs(dot([d[a * 3], d[a * 3 + 1], d[a * 3 + 2]], normal));
    if (c > best) {
      best = c;
      step = vol.spacing[a];
    }
  }
  return step;
}

/** center を、面の法線の向きに slices 枚分動かす。ボリュームの範囲に収める。 */
export function stepCenter(vol: ResliceVolume, layout: PanelLayout, center: Vec3, slices: number): Vec3 {
  const [lo, hi] = extentAlong(vol, layout.normal);
  const now = dot(center, layout.normal);
  // スライスの格子（端から step ごと）の上を送る。内視鏡への追従などで格子の間にいるときは、送る向きの隣のスライスへ進んで格子へ戻る
  // （格子の上で置いた点が、送って戻ったときに必ず「今の断面」になる）。
  const step = sliceStepMm(vol, layout.normal);
  const at = (now - lo) / step;
  const base = slices > 0 ? Math.floor(at + 1e-6) : Math.ceil(at - 1e-6);
  const next = Math.min(hi, Math.max(lo, lo + (base + slices) * step));
  const k = next - now;
  return [center[0] + layout.normal[0] * k, center[1] + layout.normal[1] * k, center[2] + layout.normal[2] * k];
}

/** 点を、3 面それぞれのスライスの格子（患者軸ごとに、端から 1 枚ぶんずつ）のいちばん近い位置に乗せる。 */
export function snapToSlices(vol: ResliceVolume, p: Vec3): Vec3 {
  const out: Vec3 = [p[0], p[1], p[2]];
  for (let a = 0; a < 3; a++) {
    const n: Vec3 = [a === 0 ? 1 : 0, a === 1 ? 1 : 0, a === 2 ? 1 : 0];
    const [lo, hi] = extentAlong(vol, n);
    const step = sliceStepMm(vol, n);
    out[a] = Math.min(hi, Math.max(lo, lo + Math.round((p[a] - lo) / step) * step));
  }
  return out;
}

/** 点を、ボリュームの外接の箱（患者軸）に収める。 */
export function clampToVolume(vol: ResliceVolume, p: Vec3): Vec3 {
  const out: Vec3 = [p[0], p[1], p[2]];
  for (let a = 0; a < 3; a++) {
    const n: Vec3 = [a === 0 ? 1 : 0, a === 1 ? 1 : 0, a === 2 ? 1 : 0];
    const [lo, hi] = extentAlong(vol, n);
    out[a] = Math.min(hi, Math.max(lo, p[a]));
  }
  return out;
}

/** 面の何枚目か（1 始まり）と総数。表示用。 */
export function sliceIndex(vol: ResliceVolume, layout: PanelLayout, center: Vec3): { index: number; count: number } {
  const [lo, hi] = extentAlong(vol, layout.normal);
  const step = sliceStepMm(vol, layout.normal);
  const count = Math.max(1, Math.round((hi - lo) / step) + 1);
  const index = Math.min(count, Math.max(1, Math.round((dot(center, layout.normal) - lo) / step) + 1));
  return { index, count };
}
