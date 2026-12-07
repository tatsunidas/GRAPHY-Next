/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */

/**
 * 塗り ROI（3D マスク）の「塗ったスライス」への移動先を決める純関数。
 * 添字は、マスクの元画像の並び（sourceIds）での位置。`paintedZ` は昇順。
 */

/** 表示中のスライスに塗りがあれば動かない（null）。無ければ最寄り（同距離は小さい方）。塗りが無ければ null。 */
export function nearestPainted(paintedZ: readonly number[], curZ: number): number | null {
  if (paintedZ.length === 0 || paintedZ.includes(curZ)) return null;
  let best = paintedZ[0];
  for (const z of paintedZ) if (Math.abs(z - curZ) < Math.abs(best - curZ)) best = z;
  return best;
}

/** 表示中より前（dir=-1）／後（dir=+1）で、最も近い塗ったスライス。端では null。 */
export function stepPainted(paintedZ: readonly number[], curZ: number, dir: -1 | 1): number | null {
  if (dir > 0) return paintedZ.find((z) => z > curZ) ?? null;
  for (let i = paintedZ.length - 1; i >= 0; i--) if (paintedZ[i] < curZ) return paintedZ[i];
  return null;
}
