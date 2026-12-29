/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 推論で得た確率の結果と、そのしきい値。受け取った確率は手元に持ち、しきい値を動かしてもサーバーへは何も送らない。
 */
import type { AiGrid } from "../viewer/aiSegGeometry";

export const DEFAULT_THRESHOLD = 0.5;

export interface ProbabilityResult {
  seriesUid: string;
  grid: AiGrid;
  /** 0..1、z が最も遅い。 */
  data: Float32Array;
  model: string;
  version: string;
  /** 結果の名前（塗り ROI の名前の頭）。無ければ画面の既定。 */
  name?: string;
  /** プラグインが指定した初期値。 */
  initial?: number;
}

export interface ProbabilityState extends ProbabilityResult {
  id: number;
  threshold: number;
  mode: "fill" | "heat";
}

let current: ProbabilityState | null = null;
let seq = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export const getProbability = () => current;
export function subscribeProbability(l: () => void): () => void {
  listeners.add(l);
  return () => void listeners.delete(l);
}

const validThreshold = (v: unknown): v is number => typeof v === "number" && v >= 0 && v <= 1;

/** 新しい結果を出す（前の結果は置き換える）。 */
export function openProbability(r: ProbabilityResult): void {
  const initial = validThreshold(r.initial) ? r.initial : undefined;
  current = { ...r, initial, id: ++seq, threshold: initial ?? DEFAULT_THRESHOLD, mode: "fill" };
  emit();
}

export function setProbability(patch: Partial<Pick<ProbabilityState, "threshold" | "mode">>): void {
  if (!current) return;
  if (patch.threshold !== undefined && !validThreshold(patch.threshold)) return;
  current = { ...current, ...patch };
  emit();
}

export function closeProbability(): void {
  if (!current) return;
  current = null;
  emit();
}

/** しきい値以上の所が 1 のマスク。 */
export function thresholdMask(data: Float32Array, threshold: number): Uint8Array {
  const out = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) out[i] = data[i] >= threshold ? 1 : 0;
  return out;
}

export function countAtLeast(data: Float32Array, threshold: number): number {
  let n = 0;
  for (let i = 0; i < data.length; i++) if (data[i] >= threshold) n++;
  return n;
}

/** 色で見るときの 1 枚ぶんの RGBA（低い = 青、高い = 赤。0.05 未満は描かない）。 */
export function heatSliceRgba(data: Float32Array, k: number, cols: number, rows: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(cols * rows * 4);
  const off = k * cols * rows;
  for (let i = 0; i < cols * rows; i++) {
    const p = data[off + i];
    if (!(p >= 0.05)) continue;
    out[i * 4] = 255 * Math.min(1, Math.max(0, 2 * p - 0.5));
    out[i * 4 + 1] = 255 * Math.max(0, 1 - Math.abs(2 * p - 1));
    out[i * 4 + 2] = 255 * Math.min(1, Math.max(0, 1.5 - 2 * p));
    out[i * 4 + 3] = 60 + 130 * Math.min(1, p);
  }
  return out;
}
