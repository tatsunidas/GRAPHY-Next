/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 時相のあるシリーズの「時相ごとの画像の並び」の登録（純関数。Cornerstone に触らない）。
 * 画像 ID から、その画像が何番目の時相かと、同じシリーズの全時相の並びを引く。
 */

export interface PhaseStacks {
  /** `stacks[t]` が時相 t の並び（z 順。全時相で同じ長さ）。 */
  stacks: ReadonlyArray<ReadonlyArray<string>>;
  t: number;
}

const byImage = new Map<string, PhaseStacks>();
const listeners = new Set<() => void>();

export function registerPhaseStacks(stacks: ReadonlyArray<ReadonlyArray<string>>): void {
  if (stacks.length < 2) return;
  stacks.forEach((ids, t) => ids.forEach((id) => byImage.set(id, { stacks, t })));
}

export const phaseOfImage = (imageId: string | undefined): PhaseStacks | undefined =>
  imageId ? byImage.get(imageId) : undefined;

export const sameStack = (a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean =>
  a.length === b.length && a.every((id, i) => id === b[i]);

/** 表示中の時相が変わったことの通知（ROI マネージャの表示の更新用）。 */
export function subscribePhaseView(l: () => void): () => void {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

export function notifyPhaseView(): void {
  for (const l of [...listeners]) l();
}
