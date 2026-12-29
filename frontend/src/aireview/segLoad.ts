/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 比べる SEG の画素（マスク）と格子（属性ダンプ）を読む。
import { fetchInstanceTags, fetchInstances, fetchSeries, fetchSeriesLayout, readDicomSegMerged, type TagDumpRow } from "../api";
import type { SegData, SegGrid } from "./segDiff";

const decodeBase64 = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

const norm = (t: string) => t.replace(/[(),\s]/g, "").toUpperCase();
const numbers = (rows: ReadonlyArray<TagDumpRow>, tag: string): number[] | null => {
  const hit = rows.find((r) => norm(r.tag) === tag && r.value);
  if (!hit) return null;
  const out = hit.value.split("\\").map(Number);
  return out.every(Number.isFinite) ? out : null;
};

/** Shared Functional Groups の向き・画素間隔・スライス間隔。 */
export function gridFromTags(rows: ReadonlyArray<TagDumpRow>, size: { rows: number; columns: number }): SegGrid {
  const spacing = numbers(rows, "00280030");
  return {
    ...size,
    iop: numbers(rows, "00200037"),
    pixelSpacing: spacing && spacing.length >= 2 ? [spacing[0], spacing[1]] : null,
    sliceSpacing: numbers(rows, "00180088")?.[0] ?? null,
  };
}

/** @throws 読めないとき。シリーズに SEG が複数あると、どれを読むか指定できないので {@link MultipleSegError}。 */
export async function loadSegData(studyUid: string, seriesUid: string): Promise<SegData> {
  const instances = await fetchInstances(studyUid, seriesUid);
  if (instances.length !== 1) throw new MultipleSegError();
  const [seg, tags] = await Promise.all([
    readDicomSegMerged(studyUid, seriesUid),
    fetchInstanceTags(studyUid, seriesUid, instances[0].sopInstanceUid),
  ]);
  if (!seg) throw new Error("no segments");
  return {
    grid: gridFromTags(tags, { rows: seg.rows, columns: seg.columns }),
    segments: seg.segments.map((s) => ({
      label: s.label,
      frames: s.frames.map((f) => ({ ipp: f.imagePositionPatient, mask: decodeBase64(f.mask), sop: f.referencedSopInstanceUid })),
    })),
  };
}

/**
 * 元画像のスライス番号（1 始まり・ビューアのスライス送りと同じ並び）。同じ検査の画像シリーズから
 * `sop` を含むものを探す。見つからない・読めないときは null。
 */
export async function findSliceNumber(studyUid: string, sop: string): Promise<{ number: number; count: number } | null> {
  const series = await fetchSeries(studyUid);
  for (const x of series) {
    if (["SEG", "PR", "SR", "KO"].includes((x.modality ?? "").toUpperCase())) continue;
    const layout = await fetchSeriesLayout(studyUid, x.seriesInstanceUid);
    const cell = layout.cells.find((c) => c.sopInstanceUid === sop);
    if (cell) return { number: cell.z + 1, count: layout.nZ };
  }
  return null;
}

export class MultipleSegError extends Error {
  constructor() {
    super("series has more than one SEG instance");
  }
}
