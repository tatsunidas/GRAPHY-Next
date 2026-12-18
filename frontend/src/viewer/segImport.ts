/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * DICOM SEG 読込 → Cornerstone labelmap（Mask）復元。
 *
 * backend `/api/dicom/seg` が返すセグメント毎のマスク平面を、**表示中の source シリーズ**へ Mask
 * として復元する。RTSTRUCT インポート（`rtstructImport.ts`）が注釈（ROI）を復元するのに対し、こちらは
 * ラスタ（Mask）を直接復元するため、以後 3D Viewer の SceneObjectPanel / 中心線解析 / Volumetry から
 * 手動ラスタ化なしにそのまま利用できる（`fw/mask-driven-pipelines-gap-analysis.md` 課題#2/#3）。
 * 現在表示中スタディの SEG シリーズ（Modality=SEG）をまとめて取り込む。
 */
import { fetchSeries, readDicomSegChunked } from "../api";
import { SegTooLargeError } from "./segChunks";
import { getViewerContext } from "./viewerContext";
import { firstBaseViewport, importMaskFrames } from "./maskFrames";
import { emptyRejectCounts, totalRejected, type SegRejectCounts } from "./segFramePlacement";

/** SEG 取込の結果。`rejected` は位置が合わず載せなかった分の集計、`rejectedLabels` はその SEG の名前。 */
export interface SegImportSummary {
  segments: number;
  rejected: SegRejectCounts;
  rejectedLabels: string[];
  /** 読み込める SEG シリーズがスタディに 1 本もあったか。 */
  hadSeg: boolean;
  /** 読み込みに失敗した SEG（「SEG が無い」と区別して伝えるため）。`tooLarge` は 1 セグメントが大きすぎて読めない。 */
  failures: { label: string; tooLarge: boolean; bytes: number; detail: string }[];
  /** 利用者が大きな SEG の取り込みを断った（確認の結果）。 */
  cancelled: boolean;
}

/** 取り込みの前に呼ぶ確認。大きな SEG（セグメント数・見積りの大きさ）を取り込んでよいかを返す。 */
export type SegImportConfirm = (info: { label: string; segments: number; totalBytes: number }) => boolean;

/** これを超える見込みなら、取り込む前に件数と大きさを示して確認する（バイト）。 */
export const SEG_CONFIRM_BYTES = 100 * 1024 * 1024;

/**
 * 表示中スタディの SEG シリーズをすべて読み、表示中 source シリーズへ Mask を復元する。
 * 復元したセグメント総数を返す（0 なら対象 SEG 無し or 解像度不一致等で復元不可）。
 * 大きな SEG はチャンクに分けて読み、チャンクごとに復元して解放する（全部を同時にメモリへ載せない）。
 * `onProgress`（0〜1）は SEG シリーズ数と各シリーズ内のチャンク処理数から進捗率を算出して通知する
 * （RoiManagerPanel の SEG⬆ ボタンの円形プログレス表示向け）。
 */
export async function importSegForCurrentView(
  onProgress?: (frac: number) => void,
  confirmLarge?: SegImportConfirm,
): Promise<SegImportSummary> {
  const summary: SegImportSummary = { segments: 0, rejected: emptyRejectCounts(), rejectedLabels: [], hadSeg: false, failures: [], cancelled: false };
  const vp = firstBaseViewport();
  const ctx = vp ? getViewerContext(vp.id) : null;
  if (!vp || !ctx?.studyUid) return summary;
  const seriesList = await fetchSeries(ctx.studyUid).catch(() => []);
  const segSeries = seriesList.filter((s) => (s.modality ?? "").toUpperCase() === "SEG");
  if (!segSeries.length) return summary;
  summary.hadSeg = true;

  const seriesCount = segSeries.length;
  for (const [i, s] of segSeries.entries()) {
    const label = s.seriesDescription?.trim() || "SEG";
    const rejectedHere = emptyRejectCounts();
    try {
      const r = await readDicomSegChunked(
        ctx.studyUid,
        s.seriesInstanceUid,
        async (chunk, k, n) => {
          if (!chunk.segments.length) return;
          const res = await importMaskFrames(vp, chunk, label, (segFrac) => onProgress?.((i + (k + segFrac) / n) / seriesCount), true);
          if (!res) return;
          summary.segments += res.segmentCount;
          for (const key of Object.keys(rejectedHere) as Array<keyof SegRejectCounts>) rejectedHere[key] += res.rejected[key];
        },
        (info) => {
          if (info.totalBytes <= SEG_CONFIRM_BYTES || !confirmLarge) return true;
          const ok = confirmLarge({ label, segments: info.segments, totalBytes: info.totalBytes });
          if (!ok) summary.cancelled = true;
          return ok;
        },
      );
      if (r === null) break; // 利用者が断った
    } catch (e) {
      summary.failures.push({ label, tooLarge: e instanceof SegTooLargeError, bytes: e instanceof SegTooLargeError ? e.bytes : 0, detail: e instanceof Error ? e.message : String(e) });
    }
    if (totalRejected(rejectedHere) > 0) {
      for (const k of Object.keys(summary.rejected) as Array<keyof SegRejectCounts>) summary.rejected[k] += rejectedHere[k];
      summary.rejectedLabels.push(label);
    }
    onProgress?.((i + 1) / seriesCount);
  }
  return summary;
}
