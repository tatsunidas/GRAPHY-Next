/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * ROI マネージャで行のチェックを付けた ROI（塗り・球）の鍵。一覧の外（LUT のヒストグラム）からも読むための置き場。
 * 形の ROI の選択は Cornerstone の注釈の選択が持つので、ここには入れない（`selectedRoi3dId` は詳細の行を開く別の状態）。
 */
let keys: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();

export function getRoiRowSelection(): ReadonlySet<string> {
  return keys;
}

export function setRoiRowSelection(next: ReadonlySet<string> | ((current: ReadonlySet<string>) => ReadonlySet<string>)): void {
  const value = typeof next === "function" ? next(keys) : next;
  if (value === keys) return;
  keys = value;
  for (const l of [...listeners]) l();
}

export function subscribeRoiRowSelection(l: () => void): () => void {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}
