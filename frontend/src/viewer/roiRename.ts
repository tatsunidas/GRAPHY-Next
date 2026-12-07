/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */

/**
 * ROI の名前の一括変更で、各行に付ける名前を決める純関数。
 * 前後の空白は除く（［同名を選ぶ］と同じ比較規則）。空の名前は何も変えない（空配列）。
 * 連番は `名前 1`、`名前 2` …（半角スペース）。順序は渡された順。
 */
export function planRename<T extends { key: string }>(targets: readonly T[], name: string, numbered: boolean): Array<{ key: string; name: string }> {
  const base = name.trim();
  if (!base) return [];
  return targets.map((r, i) => ({ key: r.key, name: numbered ? `${base} ${i + 1}` : base }));
}
