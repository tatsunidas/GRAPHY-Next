/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 仮想内視鏡ウィンドウの経路（患者座標 LPS mm の制御点列）の編集ストア。Undo/Redo つき。
 * 3D ビューアのシーン（`scene3d`）には依存しない。ウィンドウに 1 つ。
 *
 * ドラッグ中の移動は `movePointLive`（履歴に積まない）、離したときに `commitMove`（1 回の操作として積む）。
 */
import { useSyncExternalStore } from "react";
import type { Vec3 } from "../viewer/reslice";

export interface PathState {
  points: Vec3[];
  /** 選択中の点の番号（無ければ null）。 */
  selected: number | null;
  undo: Vec3[][];
  redo: Vec3[][];
}

export const EMPTY_PATH: PathState = { points: [], selected: null, undo: [], redo: [] };
const MAX_HISTORY = 100;
const copy = (pts: Vec3[]): Vec3[] => pts.map((p) => [p[0], p[1], p[2]] as Vec3);
const same = (a: Vec3[], b: Vec3[]) => a.length === b.length && a.every((p, i) => p[0] === b[i][0] && p[1] === b[i][1] && p[2] === b[i][2]);

/** 点列を置き換えて、前の点列を履歴に積む（変わらなければ何もしない）。 */
function commit(s: PathState, before: Vec3[], next: Vec3[], selected: number | null): PathState {
  if (same(before, next)) return { ...s, points: next, selected };
  return { points: next, selected, undo: [...s.undo, copy(before)].slice(-MAX_HISTORY), redo: [] };
}

// ── 純関数（状態 → 状態）──
/** 点を足す。index を省くと末尾。足した点を選択する。 */
export function addPoint(s: PathState, p: Vec3, index?: number): PathState {
  const at = index === undefined ? s.points.length : Math.min(s.points.length, Math.max(0, index));
  const next = copy(s.points);
  next.splice(at, 0, [p[0], p[1], p[2]]);
  return commit(s, s.points, next, at);
}
export function removePoint(s: PathState, index: number): PathState {
  if (index < 0 || index >= s.points.length) return s;
  const next = copy(s.points);
  next.splice(index, 1);
  return commit(s, s.points, next, null);
}
/** ドラッグ中の移動。履歴に積まない。 */
export function movePointLive(s: PathState, index: number, p: Vec3): PathState {
  if (index < 0 || index >= s.points.length) return s;
  const next = copy(s.points);
  next[index] = [p[0], p[1], p[2]];
  return { ...s, points: next, selected: index };
}
/** ドラッグの確定。before はドラッグ前の点列。 */
export const commitMove = (s: PathState, before: Vec3[]): PathState => commit(s, before, s.points, s.selected);
export const setPoints = (s: PathState, pts: Vec3[]): PathState => commit(s, s.points, copy(pts), null);
export const clearPoints = (s: PathState): PathState => commit(s, s.points, [], null);
/** 向きを反転する（始点と終点を入れ替える）。選択は同じ点を指し続ける。 */
export function reversePoints(s: PathState): PathState {
  if (s.points.length < 2) return s;
  const sel = s.selected === null ? null : s.points.length - 1 - s.selected;
  return commit(s, s.points, copy(s.points).reverse(), sel);
}
export const selectPoint = (s: PathState, index: number | null): PathState =>
  index !== null && (index < 0 || index >= s.points.length) ? s : { ...s, selected: index };
export function undoPath(s: PathState): PathState {
  if (s.undo.length === 0) return s;
  return { points: s.undo[s.undo.length - 1], selected: null, undo: s.undo.slice(0, -1), redo: [...s.redo, copy(s.points)] };
}
export function redoPath(s: PathState): PathState {
  if (s.redo.length === 0) return s;
  return { points: s.redo[s.redo.length - 1], selected: null, undo: [...s.undo, copy(s.points)], redo: s.redo.slice(0, -1) };
}

// ── ストア ──
let state: PathState = EMPTY_PATH;
const listeners = new Set<() => void>();
function set(next: PathState): void {
  if (next === state) return;
  state = next;
  for (const l of [...listeners]) l();
}
export const getPath = (): PathState => state;
export const updatePath = (fn: (s: PathState) => PathState): void => set(fn(state));
export const resetPath = (): void => set(EMPTY_PATH);
const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => listeners.delete(cb);
};
export const usePath = (): PathState => useSyncExternalStore(subscribe, getPath, getPath);
