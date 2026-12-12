/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import type { SeriesLayout } from "./seriesLayout";

/** 4D ナビゲータ（時相 × スライスの行列）の組み立て。画素は読まず、レイアウトだけから決める。 */

export type NavigatorReason = "video" | "single-phase" | "no-slice";

export interface NavigatorRow {
  t: number;
  /** 時間連結のシリーズ名など（無ければ null。画面では「T n」）。 */
  label: string | null;
}

export interface NavigatorCol {
  z: number;
}

export interface NavigatorCell {
  t: number;
  z: number;
  /** 実画像の imageId。欠け（`hasImage` が偽）は null。 */
  imageId: string | null;
}

export interface NavigatorMatrix {
  c: number;
  rows: NavigatorRow[];
  cols: NavigatorCol[];
  cells: NavigatorCell[][];
}

/** 開けるか。時相が 2 つ以上あって、動画でないとき。 */
export function navigatorAvailability(
  layout: Pick<SeriesLayout, "nT" | "nZ" | "stackAxis">,
  hasVideo: boolean,
): { ok: true } | { ok: false; reason: NavigatorReason } {
  if (hasVideo) return { ok: false, reason: "video" };
  // XA のシネ（stackAxis=t）の T はフレームで、「時相」ではない。
  if (layout.nT < 2 || layout.stackAxis === "t") return { ok: false, reason: "single-phase" };
  if (layout.nZ < 1) return { ok: false, reason: "no-slice" };
  return { ok: true };
}

/** 列の刻みの選択肢。 */
export const NAVIGATOR_STEPS = [1, 2, 4, 8] as const;

/**
 * 固定した C の中で、行＝時相・列＝スライス（`step` おきに間引く。先頭は必ず含む）の行列を作る。
 * `hasImage` が無い配置では、すべて実画像として扱う。
 */
export function navigatorMatrix(layout: SeriesLayout, c: number, step = 1): NavigatorMatrix {
  const cc = Math.max(0, Math.min(Math.max(0, layout.nC - 1), Math.round(c)));
  const k = Math.max(1, Math.round(step));
  const cols: NavigatorCol[] = [];
  for (let z = 0; z < layout.nZ; z += k) cols.push({ z });
  const rows: NavigatorRow[] = [];
  const cells: NavigatorCell[][] = [];
  for (let t = 0; t < layout.nT; t++) {
    rows.push({ t, label: layout.tLabels?.[t] ?? null });
    const stack = layout.zStack(cc, t);
    cells.push(
      cols.map(({ z }) => {
        const real = layout.hasImage ? layout.hasImage(cc, t, z) : true;
        const imageId = real ? stack[z] ?? null : null;
        return { t, z, imageId };
      }),
    );
  }
  return { c: cc, rows, cols, cells };
}

/** 欠けたセルの (t, z)。間引かず、レイアウト全体で数える（MCP と画面の突き合わせに使う）。 */
export function missingCells(layout: SeriesLayout, c: number): Array<{ t: number; z: number }> {
  const cc = Math.max(0, Math.min(Math.max(0, layout.nC - 1), Math.round(c)));
  const out: Array<{ t: number; z: number }> = [];
  if (!layout.hasImage) return out;
  for (let t = 0; t < layout.nT; t++) {
    for (let z = 0; z < layout.nZ; z++) {
      if (!layout.hasImage(cc, t, z)) out.push({ t, z });
    }
  }
  return out;
}
