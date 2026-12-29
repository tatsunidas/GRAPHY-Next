/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 所見リストと検査一覧の列の、画面に依らない決まり。
import type { SeriesLayoutDto } from "../api";
import type { SortState } from "../tableSort";
import type { FindingRow, FindingRun, FindingStatus, StudySummary } from "./api";

export interface ListedFinding {
  /** 通し番号（1 始まり。絞り込んでも変わらない）。 */
  no: number;
  run: FindingRun;
  finding: FindingRow;
}

export function listFindings(runs: FindingRun[]): ListedFinding[] {
  return runs.flatMap((run) => run.findings.map((finding) => ({ run, finding }))).map((x, i) => ({ no: i + 1, ...x }));
}

export const modelKey = (run: { modelName: string; modelVersion: string }) => `${run.modelName} ${run.modelVersion}`;

export function filterFindings(rows: ListedFinding[], status: FindingStatus | "ALL", model: string): ListedFinding[] {
  return rows.filter((r) => (status === "ALL" || r.finding.status === status) && (!model || modelKey(r.run) === model));
}

export function parsePoints(points: string | null): Array<[number, number, number]> {
  return points ? points.split(";").map((p) => p.split(",").map(Number) as [number, number, number]) : [];
}

/** 画像の番号（1 始まり）。シリーズに無ければ null。 */
export function imageNumber(layout: SeriesLayoutDto, sop: string, frameNumber: number | null): number | null {
  const cell = layout.cells.find((c) => c.sopInstanceUid === sop
    && (frameNumber === null || c.frame === undefined || c.frame < 0 || c.frame === frameNumber - 1));
  if (!cell) return null;
  return layout.axes?.stackAxis === "t" && frameNumber !== null ? frameNumber : cell.z + 1;
}

export type AiSortKey = "aiNeedsReview" | "aiUnreviewed";

export const isAiSortKey = (key: string): key is AiSortKey => key === "aiNeedsReview" || key === "aiUnreviewed";

/**
 * AI の列での並び替え。同じ件数なら未確認の多い順。件数の後ろに「印なし」、その後ろに AI の結果が無い検査（昇順でも降順でも）。
 */
export function sortByAi<T extends { studyInstanceUid: string }>(
  studies: T[],
  sort: SortState,
  summaries: ReadonlyMap<string, StudySummary>,
): T[] {
  const sign = sort.dir === "asc" ? 1 : -1;
  const value = (s: StudySummary) => (sort.key === "aiNeedsReview" ? s.needsReview : s.unreviewed);
  const rank = (s: StudySummary | undefined) => (!s ? 2 : value(s) === null ? 1 : 0);
  return [...studies].sort((a, b) => {
    const [x, y] = [summaries.get(a.studyInstanceUid), summaries.get(b.studyInstanceUid)];
    if (rank(x) !== rank(y)) return rank(x) - rank(y);
    if (!x || !y) return 0;
    return sign * ((value(x) ?? 0) - (value(y) ?? 0)) || y.unreviewed - x.unreviewed;
  });
}
