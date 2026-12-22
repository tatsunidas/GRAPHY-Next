/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 仮想内視鏡ウィンドウの経路（患者座標 LPS mm の制御点列）の編集ストア。経路は複数持てて、1 本が選択中（編集と内視鏡の対象）。
 * Undo/Redo は経路ごと（点の編集）。3D ビューアのシーン（`scene3d`）には依存しない。ウィンドウに 1 つ。
 *
 * ドラッグ中の移動は `movePointLive`（履歴に積まない）、離したときに `commitMove`（1 回の操作として積む）。
 */
import { useSyncExternalStore } from "react";
import type { Vec3 } from "../viewer/reslice";

export interface PathState {
  points: Vec3[];
  /** 選択中の点の番号（昇順・重複なし。無ければ空）。 */
  selected: number[];
  /** Shift＋クリックの範囲の起点（最後に 1 個だけ選んだ・足した点）。 */
  anchor: number | null;
  undo: Vec3[][];
  redo: Vec3[][];
}

export const EMPTY_PATH: PathState = { points: [], selected: [], anchor: null, undo: [], redo: [] };
const MAX_HISTORY = 100;
const copy = (pts: Vec3[]): Vec3[] => pts.map((p) => [p[0], p[1], p[2]] as Vec3);
const same = (a: Vec3[], b: Vec3[]) => a.length === b.length && a.every((p, i) => p[0] === b[i][0] && p[1] === b[i][1] && p[2] === b[i][2]);

/** 点列を置き換えて、前の点列を履歴に積む（変わらなければ何もしない）。 */
function commit<S extends PathState>(s: S, before: Vec3[], next: Vec3[], selected: number[]): S {
  const anchor = selected.length === 1 ? selected[0] : null;
  if (same(before, next)) return { ...s, points: next, selected, anchor };
  return { ...s, points: next, selected, anchor, undo: [...s.undo, copy(before)].slice(-MAX_HISTORY), redo: [] };
}

// ── 純関数（状態 → 状態）──
/** 点を足す。index を省くと末尾。足した点を選択する。 */
export function addPoint<S extends PathState>(s: S, p: Vec3, index?: number): S {
  const at = index === undefined ? s.points.length : Math.min(s.points.length, Math.max(0, index));
  const next = copy(s.points);
  next.splice(at, 0, [p[0], p[1], p[2]]);
  return commit(s, s.points, next, [at]);
}
export function removePoint<S extends PathState>(s: S, index: number): S {
  if (index < 0 || index >= s.points.length) return s;
  const next = copy(s.points);
  next.splice(index, 1);
  return commit(s, s.points, next, []);
}
/** 複数の点をまとめて消す（履歴には 1 回）。範囲外の番号は無視する。 */
export function removePoints<S extends PathState>(s: S, indices: readonly number[]): S {
  const drop = new Set(indices.filter((i) => Number.isInteger(i) && i >= 0 && i < s.points.length));
  if (drop.size === 0) return s;
  return commit(s, s.points, copy(s.points.filter((_, i) => !drop.has(i))), []);
}
/** ドラッグ中の移動。履歴に積まない。 */
export function movePointLive<S extends PathState>(s: S, index: number, p: Vec3): S {
  if (index < 0 || index >= s.points.length) return s;
  const next = copy(s.points);
  next[index] = [p[0], p[1], p[2]];
  return { ...s, points: next, selected: [index], anchor: index };
}
/** ドラッグの確定。before はドラッグ前の点列。 */
export const commitMove = <S extends PathState>(s: S, before: Vec3[]): S => commit(s, before, s.points, s.selected);
export const setPoints = <S extends PathState>(s: S, pts: Vec3[]): S => commit(s, s.points, copy(pts), []);
export const clearPoints = <S extends PathState>(s: S): S => commit(s, s.points, [], []);
/** 向きを反転する（始点と終点を入れ替える）。選択は同じ点を指し続ける。 */
export function reversePoints<S extends PathState>(s: S): S {
  if (s.points.length < 2) return s;
  const last = s.points.length - 1;
  const r = commit(s, s.points, copy(s.points).reverse(), s.selected.map((i) => last - i).sort((a, b) => a - b));
  return { ...r, anchor: s.anchor === null ? null : last - s.anchor };
}
const inRange = (s: PathState, index: number) => Number.isInteger(index) && index >= 0 && index < s.points.length;
/** 1 個だけ選ぶ（null で選択なし）。 */
export const selectPoint = <S extends PathState>(s: S, index: number | null): S =>
  index === null ? { ...s, selected: [], anchor: null } : inRange(s, index) ? { ...s, selected: [index], anchor: index } : s;
/** 選択に足す・選択から外す（Ctrl/⌘＋クリック）。 */
export function togglePoint<S extends PathState>(s: S, index: number): S {
  if (!inRange(s, index)) return s;
  const selected = s.selected.includes(index) ? s.selected.filter((i) => i !== index) : [...s.selected, index].sort((a, b) => a - b);
  return { ...s, selected, anchor: index };
}
/** 起点からここまでを選ぶ（Shift＋クリック）。起点が無ければ 1 個だけ選ぶ。 */
export function selectRange<S extends PathState>(s: S, index: number): S {
  if (!inRange(s, index)) return s;
  if (s.anchor === null || !inRange(s, s.anchor)) return selectPoint(s, index);
  const lo = Math.min(s.anchor, index);
  const hi = Math.max(s.anchor, index);
  return { ...s, selected: Array.from({ length: hi - lo + 1 }, (_, k) => lo + k) };
}
export const selectAllPoints = <S extends PathState>(s: S): S => (s.points.length === 0 ? s : { ...s, selected: s.points.map((_, i) => i) });
/**
 * 一覧の下の削除ボタン（と経路メニュー）が何を消すか。
 * none＝点が無い / some＝選んだ点だけ / path＝全部の点を選んでいる（経路ごと）/ all＝選択なし（確かめてから全部の点）。
 */
export type DeleteIntent = "none" | "some" | "path" | "all";
export function deleteIntent(s: PathState): DeleteIntent {
  if (s.points.length === 0) return "none";
  if (s.selected.length === 0) return "all";
  return s.selected.length >= s.points.length ? "path" : "some";
}
export function undoPath<S extends PathState>(s: S): S {
  if (s.undo.length === 0) return s;
  return { ...s, points: s.undo[s.undo.length - 1], selected: [], anchor: null, undo: s.undo.slice(0, -1), redo: [...s.redo, copy(s.points)] };
}
export function redoPath<S extends PathState>(s: S): S {
  if (s.redo.length === 0) return s;
  return { ...s, points: s.redo[s.redo.length - 1], selected: [], anchor: null, undo: [...s.undo, copy(s.points)], redo: s.redo.slice(0, -1) };
}

// ── 複数の経路 ──
/** 経路 1 本。編集の状態（点・選択・履歴）に、名前・色・表示を足したもの。 */
export interface PathItem extends PathState {
  id: string;
  /** 通し番号（1 から）。既定の名前「経路 N」と既定の色に使う。 */
  seq: number;
  /** 利用者が付けた名前。空なら既定の名前。 */
  name: string;
  /** 断面に描く色（#rrggbb）。 */
  color: string;
  /** 断面に描くか。 */
  visible: boolean;
}
export interface PathsState {
  paths: PathItem[];
  activeId: string;
}

/** 経路の既定の色（通し番号の順）。 */
export const PATH_COLORS = ["#ff8a1f", "#35c8e8", "#6bd48a", "#e86bd0", "#e8d44f", "#8f9bff", "#ff6b6b", "#4fe0c0"];
const makeItem = (seq: number): PathItem => ({ ...EMPTY_PATH, id: `p${seq}`, seq, name: "", color: PATH_COLORS[(seq - 1) % PATH_COLORS.length], visible: true });
export const initialPaths = (): PathsState => ({ paths: [makeItem(1)], activeId: "p1" });
const nextSeq = (s: PathsState): number => s.paths.reduce((m, p) => Math.max(m, p.seq), 0) + 1;
const mapItem = (s: PathsState, id: string, fn: (p: PathItem) => PathItem): PathsState => {
  let changed = false;
  const paths = s.paths.map((p) => {
    if (p.id !== id) return p;
    const q = fn(p);
    if (q !== p) changed = true;
    return q;
  });
  return changed ? { ...s, paths } : s;
};

export const activePath = (s: PathsState): PathItem => s.paths.find((p) => p.id === s.activeId) ?? s.paths[0];
/** 選択中の経路を編集する。非表示の経路に点が増えたら、表示に戻す（見えない所へ点が増えないように）。 */
export function editActive(s: PathsState, fn: (p: PathItem) => PathItem): PathsState {
  return mapItem(s, activePath(s).id, (p) => {
    const q = fn(p);
    return !q.visible && q.points.length > p.points.length ? { ...q, visible: true } : q;
  });
}
/** 空の経路を足して、選択中にする。 */
export function addPath(s: PathsState, points: Vec3[] = [], name = ""): PathsState {
  const item = { ...makeItem(nextSeq(s)), points: copy(points), name };
  return { paths: [...s.paths, item], activeId: item.id };
}
/** 保存・ファイルに書く 1 本ぶん（編集の履歴と選択は含めない）。 */
export interface PathSeed {
  name: string;
  color: string;
  visible: boolean;
  points: Vec3[];
}
export const toSeeds = (s: PathsState): PathSeed[] => s.paths.map((p) => ({ name: p.name, color: p.color, visible: p.visible, points: copy(p.points) }));
const fromSeed = (seed: PathSeed, seq: number): PathItem => ({ ...makeItem(seq), name: seed.name, color: seed.color, visible: seed.visible, points: copy(seed.points) });
/** 保存してあった経路の一式から始める（先頭が選択中）。空なら初期の状態。 */
export function loadPaths(seeds: PathSeed[]): PathsState {
  if (seeds.length === 0) return initialPaths();
  return { paths: seeds.map((x, i) => fromSeed(x, i + 1)), activeId: "p1" };
}
/** 経路を足す（ファイルからの読み込み）。今の経路は変えない。足した最初の 1 本が選択中になる。 */
export function appendPaths(s: PathsState, seeds: PathSeed[]): PathsState {
  if (seeds.length === 0) return s;
  const base = nextSeq(s);
  const added = seeds.map((x, i) => fromSeed(x, base + i));
  return { paths: [...s.paths, ...added], activeId: added[0].id };
}
/** 経路を消す。選択中を消したら、隣の経路が選択中になる。最後の 1 本を消すと、空の経路 1 が残る。 */
export function removePath(s: PathsState, id: string): PathsState {
  const at = s.paths.findIndex((p) => p.id === id);
  if (at < 0) return s;
  const paths = s.paths.filter((p) => p.id !== id);
  if (paths.length === 0) return initialPaths();
  return { paths, activeId: s.activeId === id ? paths[Math.min(at, paths.length - 1)].id : s.activeId };
}
/** 経路を複製して（点と色以外は新規）、選択中にする。 */
export function duplicatePath(s: PathsState, id: string): PathsState {
  const src = s.paths.find((p) => p.id === id);
  return src ? addPath(s, src.points) : s;
}
export const renamePath = (s: PathsState, id: string, name: string): PathsState => mapItem(s, id, (p) => (p.name === name.trim() ? p : { ...p, name: name.trim() }));
export const setPathColor = (s: PathsState, id: string, color: string): PathsState => mapItem(s, id, (p) => (p.color === color ? p : { ...p, color }));
export const setPathVisible = (s: PathsState, id: string, visible: boolean): PathsState => mapItem(s, id, (p) => (p.visible === visible ? p : { ...p, visible }));
export const setActivePath = (s: PathsState, id: string): PathsState => (s.activeId === id || !s.paths.some((p) => p.id === id) ? s : { ...s, activeId: id });

// ── ストア ──
let state: PathsState = initialPaths();
const listeners = new Set<() => void>();
function set(next: PathsState): void {
  if (next === state) return;
  state = next;
  for (const l of [...listeners]) l();
}
export const getPaths = (): PathsState => state;
export const updatePaths = (fn: (s: PathsState) => PathsState): void => set(fn(state));
/** 選択中の経路の点を編集する。 */
export const updatePath = (fn: (p: PathItem) => PathItem): void => set(editActive(state, fn));
export const resetPaths = (): void => set(initialPaths());
export const subscribePaths = (cb: () => void): (() => void) => {
  listeners.add(cb);
  return () => void listeners.delete(cb);
};
const subscribe = subscribePaths;
export const usePaths = (): PathsState => useSyncExternalStore(subscribe, getPaths, getPaths);
