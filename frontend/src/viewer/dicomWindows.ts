/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 画像が持つ DICOM の窓の一覧（WindowCenter / WindowWidth の組）と、タイルごとの控え。
 * 控えは、画面のメニューとツールバーが「操作の対象のタイル」の窓を出すのに使う。
 */

export interface DicomWindow {
  readonly center: number;
  readonly width: number;
}

const list = (v: unknown): unknown[] => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);

/** voiLutModule の windowCenter / windowWidth を、同じ順番どうしで組にする。使えない組は除く。 */
export function dicomWindowsOf(voiLutModule: unknown): DicomWindow[] {
  const m = (voiLutModule ?? {}) as { windowCenter?: unknown; windowWidth?: unknown };
  const centers = list(m.windowCenter);
  const widths = list(m.windowWidth);
  const out: DicomWindow[] = [];
  for (let i = 0; i < Math.min(centers.length, widths.length); i++) {
    const center = Number(centers[i]);
    const width = Number(widths[i]);
    if (Number.isFinite(center) && Number.isFinite(width) && width > 0) out.push({ center, width });
  }
  return out;
}

/** 一覧に出す表示（`scale` は画面の W/L の係数。SUV 校正済みなら SUV の係数）。 */
export interface TileWindows {
  readonly windows: readonly DicomWindow[];
  readonly scale: number;
}

const tiles = new Map<string, TileWindows>();
const listeners = new Set<() => void>();

export function publishTileWindows(tileId: string, next: TileWindows | null): void {
  const prev = tiles.get(tileId);
  if (!next) {
    if (!tiles.delete(tileId)) return;
  } else {
    if (prev && JSON.stringify(prev) === JSON.stringify(next)) return;
    tiles.set(tileId, next);
  }
  listeners.forEach((l) => l());
}

export function getTileWindows(tileId: string | null | undefined): TileWindows | null {
  return (tileId && tiles.get(tileId)) || null;
}

export function subscribeTileWindows(l: () => void): () => void {
  listeners.add(l);
  return () => void listeners.delete(l);
}
