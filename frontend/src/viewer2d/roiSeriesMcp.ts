/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 外部 AI クライアントへ返す「シリーズ × ROI の表」。画面の「複数シリーズの表」と同じ組み立て（`roiSeriesTableRun`）を通る。
 * 読み取りと計算だけ。対象の ROI は、2D ビューアが今出している面の ROI。患者名・説明は返さない（ROI の名前は設定がオンのときだけ）。
 */
import { annotation as csAnnotation } from "@cornerstonejs/tools";
import { fetchSeries, fetchStatus } from "../api";
import { readRoiSources } from "./roiSeriesRoi";
import { runRoiSeriesTable, type TableSeries } from "./roiSeriesTableRun";
import type { BridgeDeps } from "./assistantBridge";

export type RoiSeriesMcpResult = { ok: true; data: unknown } | { ok: false; error: string };

export async function executeRoiSeriesTable(deps: BridgeDeps, params: unknown, includeLabels: boolean): Promise<RoiSeriesMcpResult> {
  const p = params as { study: string; series: string[]; target?: number; reference?: number };
  const uids = deps.readRois().flatMap((r) => {
    const uid = (r as { roiUid?: string }).roiUid;
    return uid ? [uid] : [];
  });
  // ROI の番号（対象 A・参照 B の既定）は画面の一覧と同じ順（注釈の保管順）にする。タイルの一覧の順は違う
  const stored = (csAnnotation.state.getAllAnnotations() as { annotationUID?: string }[]).map((x) => x.annotationUID);
  const ordered = [...new Set(uids)].sort((x, y) => stored.indexOf(x) - stored.indexOf(y));
  const usable = readRoiSources(ordered).filter((r) => !r.problem);
  if (!usable.length) return { ok: false, error: "roi-table-no-roi" };
  const rois = usable.filter((r) => r.frameOfReferenceUid === usable[0].frameOfReferenceUid);

  const listed = await fetchSeries(p.study);
  const series: TableSeries[] = [];
  for (const uid of p.series) {
    const found = listed.find((s) => s.seriesInstanceUid === uid);
    if (!found) return { ok: false, error: "roi-table-unknown-series" };
    const drawn = rois.find((r) => r.seriesUid === uid);
    series.push({
      studyUid: p.study,
      seriesUid: uid,
      seriesNumber: found.seriesNumber,
      label: `#${found.seriesNumber ?? "?"}`,
      c: drawn?.c ?? 0,
      t: drawn?.t ?? 0,
    });
  }

  // 画面と同じく、指定が無ければ先頭の 2 件を対象 A・参照 B にする
  const a = (p.target ?? 1) - 1;
  const b = (p.reference ?? 2) - 1;
  const explicit = p.target !== undefined || p.reference !== undefined;
  const valid = a !== b && a >= 0 && b >= 0 && a < rois.length && b < rois.length;
  if (explicit && !valid) return { ok: false, error: "roi-table-bad-compare" };

  const mode = (await fetchStatus()).mode === "web" ? "web" : "standalone";
  const result = await runRoiSeriesTable({ mode, rois, series, compare: valid ? { a, b } : null });
  return {
    ok: true,
    data: {
      rois: rois.map((r, i) => ({ index: i + 1, ...(includeLabels ? { name: r.name } : {}), areaMm2: r.areaMm2 })),
      otherFrameRois: usable.length - rois.length,
      compare: result.compare ? { target: result.compare.a + 1, reference: result.compare.b + 1 } : null,
      rows: result.rows.map((row) => ({
        seriesUid: row.series.seriesUid,
        seriesNumber: row.series.seriesNumber,
        modality: row.modality,
        unit: row.unit,
        values: row.cells.map((c, i) => ({
          roi: i + 1,
          slice: c.slice,
          sliceOffsetMm: c.stats ? c.sliceOffsetMm : null,
          mean: c.stats?.mean ?? null,
          sd: c.stats?.sd ?? null,
          min: c.stats?.min ?? null,
          max: c.stats?.max ?? null,
          median: c.stats?.median ?? null,
          n: c.stats?.n ?? null,
          reason: c.reason,
        })),
        compare: row.compare,
      })),
    },
  };
}
