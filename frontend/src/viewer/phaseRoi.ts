/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 時間連結タイル（時相 = 別シリーズ）と ROI の対応の規則。
 *
 * <p>ROI の scope は**元のシリーズの座標**で書く（`seriesUid` = その時相のシリーズ、`t = 0`）。
 * 元のシリーズを単体で開いても同じに出る。T を「全て」にした ROI だけ、連結のどの時相にも出る。
 * その間、注釈の参照画像は表示中の時相へ載せ替えるので、元の画像は {@link homeImageIdOf} で引く。
 */
import type { DimScope } from "./roiMaskStore";

/** 時間連結の時相の対応。`seriesUids[t]` が時相 t の元シリーズ。 */
export interface ConcatPhases {
  seriesUids: readonly string[];
  /** 表示中の時相。 */
  current: number;
  /** 時相 t・チャンネル c の画像の並び（z 順）。 */
  stack: (c: number, t: number) => string[];
}

interface ViewLike {
  studyUid: string;
  seriesUid: string;
  c: number;
  t: number;
  z: number;
  phases?: ConcatPhases;
  sourceAt?: (z: number, t: number) => { studyUid: string; seriesUid: string } | undefined;
}

/** 表示中の画像で ROI を作るときの scope の土台（どのシリーズの、どの T か）。 */
export function scopeBaseOf(view: ViewLike): { studyUid: string; seriesUid: string; t: number } {
  const seriesUid = view.phases?.seriesUids[view.phases.current];
  if (!seriesUid) return { studyUid: view.studyUid, seriesUid: view.seriesUid, t: view.t };
  return { studyUid: view.sourceAt?.(view.z, view.t)?.studyUid ?? view.studyUid, seriesUid, t: 0 };
}

const dimMatch = (scope: DimScope | undefined, cur: number): boolean => scope === "all" || scope === cur;

/**
 * この表示（シリーズ・C・T）に属する ROI か。属さなければ null。
 * `homeT` は、**時間連結の全時相に出る ROI** のときだけ、その ROI の元の時相（それ以外は null）。
 */
export function matchScope(
  scope: { seriesUid?: string; c?: DimScope; t?: DimScope },
  view: { seriesUid: string; c: number; t: number; phases?: ConcatPhases },
): { homeT: number | null } | null {
  if (!dimMatch(scope.c, view.c)) return null;
  const phases = view.phases;
  if (!phases) {
    if (scope.seriesUid && scope.seriesUid !== view.seriesUid) return null;
    return dimMatch(scope.t, view.t) ? { homeT: null } : null;
  }
  const homeT = scope.seriesUid ? phases.seriesUids.indexOf(scope.seriesUid) : phases.current;
  if (homeT < 0) return null;
  if (scope.t === "all") return { homeT };
  return homeT === phases.current && (scope.t === 0 || scope.t === undefined) ? { homeT: null } : null;
}

/** 表示のために別の時相へ載せ替えた注釈の、元の画像（`metadata` に持つ）。 */
export const HOME_IMAGE_KEY = "graphyHomeImageId";

/** 保存・書き出しに使う画像。載せ替えていなければ参照画像そのもの。 */
export function homeImageIdOf(ann: { metadata?: unknown } | null | undefined): string | undefined {
  const m = ann?.metadata as { referencedImageId?: string; [HOME_IMAGE_KEY]?: string } | undefined;
  return m?.[HOME_IMAGE_KEY] ?? m?.referencedImageId;
}
