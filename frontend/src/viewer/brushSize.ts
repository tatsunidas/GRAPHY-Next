/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** ブラシの直径（画面の状態）。画素間隔がある画像は mm、無い画像は画素で数える。 */
import { useSyncExternalStore } from "react";

export const DEFAULT_BRUSH_DIAMETER = 50;

export interface BrushBounds {
  min: number;
  max: number;
  unit: "mm" | "px";
}

/** 画像が分からないときの範囲。 */
export const FALLBACK_BOUNDS: BrushBounds = { min: 0.1, max: 1000, unit: "mm" };

const tenth = (v: number) => Math.round(v * 10) / 10;

/** 下限は 1 画素ぶん、上限は画像の長い辺。 */
export function brushBounds(a: { cols: number; rows: number; spacing: { col: number; row: number } | null }): BrushBounds {
  const s = a.spacing ?? { col: 1, row: 1 };
  const min = Math.max(0.1, tenth(Math.min(s.col, s.row)));
  const max = Math.max(min, tenth(Math.max(a.cols * s.col, a.rows * s.row)));
  return { min, max, unit: a.spacing ? "mm" : "px" };
}

export const isInBounds = (v: number, b: BrushBounds): boolean => Number.isFinite(v) && v >= b.min && v <= b.max;

/** [ ] キーの 1 回ぶん。約 1.2 倍ずつ（小さい径は 0.1 刻みで必ず動く）。 */
export function stepDiameter(current: number, dir: 1 | -1, b: BrushBounds): number {
  const next = dir > 0 ? Math.max(tenth(current * 1.2), tenth(current + 0.1)) : Math.min(tenth(current / 1.2), tenth(current - 0.1));
  return Math.min(b.max, Math.max(b.min, next));
}

let diameter = DEFAULT_BRUSH_DIAMETER;
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
export const getBrushDiameter = (): number => diameter;
export function setBrushDiameter(v: number): void {
  diameter = v;
  listeners.forEach((l) => l());
}
export const useBrushDiameter = (): number => useSyncExternalStore(subscribe, getBrushDiameter, getBrushDiameter);
