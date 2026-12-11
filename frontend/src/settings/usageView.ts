/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 使用回数の棒の長さ（最大の行を 100 % にする。1 回でも見えるように下限 2 %）。 */
export function usageBars(rows: { id: string; count: number }[]): { id: string; count: number; percent: number }[] {
  const max = Math.max(1, ...rows.map((r) => r.count));
  return rows.map((r) => ({ ...r, percent: Math.max(2, Math.round((r.count / max) * 100)) }));
}
