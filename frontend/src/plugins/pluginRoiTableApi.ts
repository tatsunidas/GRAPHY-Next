/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * シリーズ×ROI の統計表の host API。計算は `viewer/roiSeriesTable`、読み込みは画面ごとの `loadVolume`（H10）。
 * ボリュームは 1 本ずつ読んで測り、まとめて抱えない。
 */
import { log } from "../log";
import { NonUniformSliceSpacingError } from "../viewer/regVolumeLoader";
import { assertSeriesRoiSet, measureRoisInVolume, type SeriesRoiReason, type SeriesRoiRow, type SeriesRoiSet } from "../viewer/roiSeriesTable";
import type { PluginSeriesRef, PluginVolume } from "./pluginTypes";

export interface PluginRoiTableRequest extends SeriesRoiSet {
  series: PluginSeriesRef[];
}

export async function measurePluginRoiTable(
  loadVolume: (ref: PluginSeriesRef) => Promise<PluginVolume | null>,
  request: PluginRoiTableRequest,
  onProgress?: (done: number, total: number) => void,
): Promise<SeriesRoiRow[]> {
  assertSeriesRoiSet(request);
  const { series } = request;
  if (!Array.isArray(series) || !series.length) throw new Error("roiTable: series is empty");

  const rows: SeriesRoiRow[] = [];
  for (let index = 0; index < series.length; index++) {
    const ref = series[index];
    let volume: PluginVolume | null = null;
    let failure: SeriesRoiReason = "no-geometry";
    try {
      volume = await loadVolume(ref);
    } catch (error) {
      failure = error instanceof NonUniformSliceSpacingError ? "non-uniform-spacing" : "load-failed";
      log.warn("roiTable: series could not be loaded", error);
    }
    if (volume) {
      rows.push(...measureRoisInVolume(volume, request, index));
    } else {
      for (const roi of request.rois) {
        rows.push({
          seriesIndex: index,
          seriesUid: ref.seriesUid,
          studyUid: ref.studyUid ?? null,
          modality: null,
          unit: null,
          roiName: roi.name,
          stats: null,
          reason: failure,
          sliceOffsetMm: null,
        });
      }
    }
    onProgress?.(index + 1, series.length);
  }
  return rows;
}
