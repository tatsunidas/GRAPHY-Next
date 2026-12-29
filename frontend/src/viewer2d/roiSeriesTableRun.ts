/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 「複数シリーズの表」の組み立て。画面（`RoiSeriesTableDialog`）と MCP（`roiSeriesMcp`）が同じここを通る。
 * 値の計算は `viewer/roiSeriesTable`（`plugins/pluginRoiTableApi` 経由）と `viewer/roiCompare`。
 */
import { metaData } from "@cornerstonejs/core";
import { fetchSeriesLayout } from "../api";
import { loadPluginVolume } from "../plugins/pluginVolumeApi";
import { measurePluginRoiTable } from "../plugins/pluginRoiTableApi";
import type { ViewerMode } from "../viewer/imageId";
import { buildLayoutFromDto } from "../viewer/seriesLayout";
import { cell } from "../viewer/roiStatsCsv";
import { compareRoiValues, type RoiCompareResult } from "../viewer/roiCompare";
import type { SeriesRoiRow } from "../viewer/roiSeriesTable";
import type { PluginVolume } from "../plugins/pluginTypes";
import type { RoiSource } from "./roiSeriesRoi";

type Vec3 = [number, number, number];

export interface TableSeries {
  studyUid: string;
  seriesUid: string;
  /** 表と CSV に出す見出し（`#1 PT 再構成 A`）。 */
  label: string;
  seriesNumber: number | null;
  c?: number;
  t?: number;
}

export interface TableCell extends SeriesRoiRow {
  /** 測ったスライス（ビューアで開いたときの番号。1 始まり）。分からなければ null。 */
  slice: number | null;
  areaMm2: number | null;
}

export interface TableRow {
  series: TableSeries;
  unit: string | null;
  modality: string | null;
  /** `rois` と同じ並び。 */
  cells: TableCell[];
  compare: RoiCompareResult | null;
}

export interface TableResult {
  rois: RoiSource[];
  /** 比較に使う ROI の添字（対象 A・参照 B）。比較しなければ null。 */
  compare: { a: number; b: number } | null;
  rows: TableRow[];
}

/** 面の番号（ボリュームの z）を、ビューアのスライス番号（1 始まり）にする。分からなければ null。 */
async function viewerSliceOf(mode: ViewerMode, series: TableSeries, volume: PluginVolume, k: number): Promise<number | null> {
  try {
    const dto = await fetchSeriesLayout(series.studyUid, series.seriesUid);
    const layout = buildLayoutFromDto(dto, mode, series.studyUid, series.seriesUid);
    if (!layout) return null;
    const stack = layout.zStack(Math.min(series.c ?? 0, layout.nC - 1), Math.min(series.t ?? 0, layout.nT - 1));
    const m = volume.indexToWorld;
    const at = [0, 4, 8].map((r) => m[r + 2] * k + m[r + 3]) as Vec3;
    let best = -1;
    let bestDistance = Infinity;
    stack.forEach((imageId, i) => {
      if (!imageId) return; // 欠けたスライス
      const ipp = (metaData.get("imagePlaneModule", imageId) as { imagePositionPatient?: number[] } | undefined)?.imagePositionPatient;
      if (!ipp) return;
      const d = Math.hypot(ipp[0] - at[0], ipp[1] - at[1], ipp[2] - at[2]);
      if (d < bestDistance) [best, bestDistance] = [i, d];
    });
    return best < 0 ? null : best + 1;
  } catch {
    return null;
  }
}

/** ROI の頂点が乗る、このボリュームのスライスの番号（測る側の `measurePolygon` と同じ丸め）。 */
function sliceIndexOf(volume: PluginVolume, vertices: readonly Vec3[]): number {
  const w = volume.worldToIndex;
  const mean = vertices.reduce((sum, p) => sum + w[8] * p[0] + w[9] * p[1] + w[10] * p[2] + w[11], 0) / vertices.length;
  return Math.min(volume.dims[2] - 1, Math.max(0, Math.round(mean)));
}

/**
 * 表を作る。シリーズは 1 本ずつ読んで測る。`cancelled` が true になったら、残りは読まずに投げる。
 * `rois` は当てられる（`problem === null`）・同じ座標系のものだけを渡す。
 */
export async function runRoiSeriesTable(args: {
  mode: ViewerMode;
  rois: RoiSource[];
  series: TableSeries[];
  compare: { a: number; b: number } | null;
  onProgress?: (done: number, total: number) => void;
  cancelled?: () => boolean;
}): Promise<TableResult> {
  const { mode, rois, series, compare } = args;
  if (!rois.length) throw new Error("roiTable: rois is empty");
  if (rois.some((r) => r.problem || r.frameOfReferenceUid !== rois[0].frameOfReferenceUid)) {
    throw new Error("roiTable: ROIs must be area ROIs in one frame of reference");
  }
  const slices: (number | null)[][] = series.map(() => rois.map(() => null));
  const flat = await measurePluginRoiTable(
    async (ref) => {
      if (args.cancelled?.()) throw new Error("cancelled");
      const index = series.findIndex((s) => s.seriesUid === ref.seriesUid);
      const volume = await loadPluginVolume(mode, () => undefined, ref);
      if (volume && volume.frameOfReferenceUid === rois[0].frameOfReferenceUid) {
        for (let i = 0; i < rois.length; i++) {
          slices[index][i] = await viewerSliceOf(mode, series[index], volume, sliceIndexOf(volume, rois[i].verticesLps));
        }
      }
      return volume;
    },
    {
      frameOfReferenceUid: rois[0].frameOfReferenceUid,
      rois: rois.map((r) => ({ name: r.name, shape: "polygon" as const, verticesLps: r.verticesLps })),
      series: series.map((s) => ({ studyUid: s.studyUid, seriesUid: s.seriesUid, c: s.c, t: s.t })),
    },
    args.onProgress,
  );
  if (args.cancelled?.()) throw new Error("cancelled");

  const rows = series.map((s, si): TableRow => {
    const cells = flat
      .filter((r) => r.seriesIndex === si)
      .map((r, i): TableCell => ({
        ...r,
        slice: r.stats ? slices[si][i] : null,
        areaMm2: r.stats ? rois[i].areaMm2 : null,
      }));
    const unit = cells.find((c) => c.unit !== null)?.unit ?? null;
    const input = (i: number) => {
      const c = cells[i];
      return c?.stats ? { mean: c.stats.mean, unit: c.stats.unit } : null;
    };
    return {
      series: s,
      unit,
      modality: cells.find((c) => c.modality !== null)?.modality ?? null,
      cells,
      compare: compare ? compareRoiValues(input(compare.a), input(compare.b)) : null,
    };
  });
  return { rois, compare, rows };
}

/** CSV（BOM 無し）。1 行が「シリーズ × ROI」の 1 組。比較の値は対象 A の行だけに入れる（集計で二重に数えないように）。 */
export function roiSeriesTableCsv(result: TableResult, reasonText: (reason: string) => string): string {
  const header = [
    "series", "modality", "unit", "roi", "role", "slice", "sliceOffsetMm",
    "mean", "sd", "min", "max", "median", "n", "area[mm2]",
    "ratio", "difference", "michelson", "weber", "compareNote", "reason",
  ];
  const num = (v: number | null | undefined) => (typeof v === "number" && Number.isFinite(v) ? String(v) : "");
  const lines = [header.map(cell).join(",")];
  for (const row of result.rows) {
    row.cells.forEach((c, i) => {
      const role = result.compare ? (i === result.compare.a ? "A" : i === result.compare.b ? "B" : "") : "";
      const cmp = role === "A" ? row.compare : null;
      const metrics = cmp ? [cmp.ratio, cmp.difference, cmp.michelson, cmp.weber] : [];
      const note = [...new Set(metrics.flatMap((m) => (m.reason ? [m.reason] : [])))].join(" ");
      const s = c.stats;
      lines.push(
        [
          row.series.label, row.modality ?? "", row.unit ?? "", c.roiName, role, c.slice ?? "", num(s ? c.sliceOffsetMm : null),
          num(s?.mean), num(s?.sd), num(s?.min), num(s?.max), num(s?.median), num(s?.n), num(c.areaMm2),
          num(cmp?.ratio.value), num(cmp?.difference.value), num(cmp?.michelson.value), num(cmp?.weber.value), note,
          c.reason ? reasonText(c.reason) : "",
        ].map(cell).join(","),
      );
    });
  }
  return lines.join("\r\n");
}
