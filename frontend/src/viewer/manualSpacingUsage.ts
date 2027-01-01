/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** この窓が手入力の寸法を使っているシリーズ（常に出す帯の中身）。 */
import type { PixelSpacingMm } from "./volumeEligibility";

export interface ManualSpacingUsage {
  seriesUid: string;
  spacing: PixelSpacingMm;
  sliceSpacing: number | null;
}

let usage: readonly ManualSpacingUsage[] = [];
const listeners = new Set<() => void>();

export function recordManualSpacing(u: ManualSpacingUsage): void {
  usage = [...usage.filter((x) => x.seriesUid !== u.seriesUid), u];
  for (const fn of listeners) fn();
}

export function clearManualSpacingUsage(): void {
  usage = [];
  for (const fn of listeners) fn();
}

export const manualSpacingUsage = (): readonly ManualSpacingUsage[] => usage;

export function subscribeManualSpacingUsage(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
