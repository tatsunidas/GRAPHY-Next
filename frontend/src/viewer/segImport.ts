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
 * 現在表示中スタディの SEG（Modality=SEG のシリーズ内の全件）を対象にする。2 件以上なら呼び出し側が選ぶ。
 */
import { fetchSeries, listDicomSegInstances, readDicomSegChunked } from "../api";
import { fitMaskNumbers } from "./segChunks";
import { HttpError } from "../http";
import { SegTooLargeError } from "./segChunks";
import { getViewerContext } from "./viewerContext";
import { firstBaseViewport, importMaskFrames } from "./maskFrames";
import { importPhasedSeg } from "./segImportPhases";
import { emptyRejectCounts, totalRejected, type SegRejectCounts } from "./segFramePlacement";
import type { RegridInfo } from "./segRegrid";

/** 取り込みの候補（SEG 1 件）。`name` は一覧の中で重ならない。 */
export interface SegCandidate {
  seriesUid: string;
  sopInstanceUid: string;
  name: string;
  date: string | null;
  time: string | null;
  segmentCount: number;
}

/** 取り込めなかった（一部を含む）理由。 */
export type SegImportReason =
  | { kind: "pixelLength"; expected: number; actual: number }
  | { kind: "compressed" | "unsupportedBits" | "brokenCompression" | "labelValue" | "readFailed" | "noForeground" | "sizeMismatch" }
  | { kind: "tooLarge"; bytes: number }
  | { kind: "notInteger"; frames: number; offset: [number, number] }
  | {
    kind: "noRecord" | "otherSeries" | "positionMismatch" | "frameNotShown" | "frameUnknown" | "oblique" | "otherSpace" | "outside" | "vanished" | "shiftOtherSpace";
    frames: number;
  };

/** SEG 1 件の結果。`segments` は塗りにできたセグメント数。 */
export interface SegImportOutcome {
  name: string;
  segments: number;
  reasons: SegImportReason[];
  /** そろえ直して取り込んだ内容（同じ内容は 1 つ）。そろえ直していなければ無い。 */
  regrids?: RegridInfo[];
}

export interface SegImportSummary {
  segments: number;
  outcomes: SegImportOutcome[];
  /** 読み込める SEG がスタディに 1 件もあったか。 */
  hadSeg: boolean;
  /** 利用者が取り込みをやめた（一覧を閉じた・大きな SEG の確認を断った）。 */
  cancelled: boolean;
  /** 位置の情報しか無い面を載せた時相（1 始まり）。時相のあるシリーズだけ。 */
  byPosition?: number;
}

/** 取り込めなかった SEG（一部を含む）があるか。 */
export const hasSegProblem = (s: SegImportSummary): boolean => s.outcomes.some((o) => o.reasons.length > 0);

/** 取り込みの前に呼ぶ確認。大きな SEG（セグメント数・見積りの大きさ）を取り込んでよいかを返す。 */
export type SegImportConfirm = (info: { label: string; segments: number; totalBytes: number }) => boolean;

/** 候補が 2 件以上のときに呼ぶ選択。null はやめる。 */
export type SegImportChoose = (candidates: SegCandidate[]) => Promise<SegCandidate[] | null>;

/** これを超える見込みなら、取り込む前に件数と大きさを示して確認する（バイト）。 */
export const SEG_CONFIRM_BYTES = 100 * 1024 * 1024;

function readReason(e: unknown): SegImportReason {
  if (e instanceof SegTooLargeError) return { kind: "tooLarge", bytes: e.bytes };
  const d = e instanceof HttpError ? e.detail : null;
  if (d?.code === "PIXEL_LENGTH") return { kind: "pixelLength", expected: Number(d.expectedBytes), actual: Number(d.actualBytes) };
  if (d?.code === "COMPRESSED") return { kind: "compressed" };
  if (d?.code === "BITS") return { kind: "unsupportedBits" };
  if (d?.code === "DEFLATE") return { kind: "brokenCompression" };
  if (d?.code === "LABEL_VALUE") return { kind: "labelValue" };
  return { kind: "readFailed" };
}

export function rejectReasons(c: SegRejectCounts, offset?: [number, number]): SegImportReason[] {
  const out: SegImportReason[] = [];
  if (c.sizeMismatch > 0) out.push({ kind: "sizeMismatch" });
  if (c.otherSeries > 0) out.push({ kind: "otherSeries", frames: c.otherSeries });
  if (c.positionMismatch > 0) out.push({ kind: "positionMismatch", frames: c.positionMismatch });
  if (c.noPosition > 0) out.push({ kind: "noRecord", frames: c.noPosition });
  if (c.frameNotShown > 0) out.push({ kind: "frameNotShown", frames: c.frameNotShown });
  if (c.frameUnknown > 0) out.push({ kind: "frameUnknown", frames: c.frameUnknown });
  if (c.notInteger > 0) out.push({ kind: "notInteger", frames: c.notInteger, offset: offset ?? [0, 0] });
  for (const kind of ["oblique", "otherSpace", "shiftOtherSpace", "outside", "vanished"] as const) {
    if (c[kind] > 0) out.push({ kind, frames: c[kind] });
  }
  return out;
}

/** 同じ名前が並ぶと選べないので、2 件目以降に番号を足す。 */
function uniqueNames(list: SegCandidate[]): SegCandidate[] {
  const seen = new Map<string, number>();
  return list.map((c) => {
    const n = (seen.get(c.name) ?? 0) + 1;
    seen.set(c.name, n);
    return n > 1 ? { ...c, name: `${c.name} (${n})` } : c;
  });
}

/**
 * 表示中スタディの SEG を、表示中 source シリーズへ Mask として復元する。候補が 2 件以上なら `choose` で選ぶ
 * （省くと全部）。大きな SEG はチャンクに分けて読み、チャンクごとに復元して解放する（全部を同時にメモリへ載せない）。
 * `onProgress`（0〜1）は SEG の件数と各件内のチャンク処理数から進捗率を算出して通知する
 * （RoiManagerPanel の SEG⬆ ボタンの円形プログレス表示向け）。
 */
export async function importSegForCurrentView(
  onProgress?: (frac: number) => void,
  confirmLarge?: SegImportConfirm,
  choose?: SegImportChoose,
): Promise<SegImportSummary> {
  const summary: SegImportSummary = { segments: 0, outcomes: [], hadSeg: false, cancelled: false };
  const vp = firstBaseViewport();
  const ctx = vp ? getViewerContext(vp.id) : null;
  if (!vp || !ctx?.studyUid) return summary;
  const seriesList = await fetchSeries(ctx.studyUid).catch(() => []);
  const segSeries = seriesList.filter((s) => (s.modality ?? "").toUpperCase() === "SEG");

  const listed: SegCandidate[] = [];
  for (const s of segSeries) {
    try {
      for (const i of await listDicomSegInstances(ctx.studyUid, s.seriesInstanceUid)) {
        listed.push({ ...i, seriesUid: s.seriesInstanceUid });
      }
    } catch (e) {
      summary.outcomes.push({ name: s.seriesDescription?.trim() || "SEG", segments: 0, reasons: [readReason(e)] });
    }
  }
  summary.hadSeg = listed.length > 0 || summary.outcomes.length > 0;
  let chosen = uniqueNames(listed);
  if (chosen.length >= 2 && choose) {
    const picked = await choose(chosen);
    if (!picked) return { ...summary, outcomes: [], cancelled: true };
    chosen = picked;
  }

  const count = chosen.length;
  for (const [i, c] of chosen.entries()) {
    const rejected = emptyRejectCounts();
    let segments = 0;
    let reasons: SegImportReason[] = [];
    const regrids = new Map<string, RegridInfo>();
    let byPosition: number | undefined;
    let offset: [number, number] | undefined;
    try {
      const r = await readDicomSegChunked(
        ctx.studyUid,
        c.seriesUid,
        async (read, k, n) => {
          if (!read.segments.length) return;
          const chunk = { ...read, segments: fitMaskNumbers(read.segments) };
          const progress = (segFrac: number) => onProgress?.((i + (k + segFrac) / n) / count);
          const stacks = getViewerContext(vp.id)?.phaseStacks;
          let res: Awaited<ReturnType<typeof importMaskFrames>>;
          if (stacks) {
            const phased = await importPhasedSeg(vp, chunk, c.name, stacks, getViewerContext(vp.id)?.t ?? 0, progress);
            byPosition ??= phased.byPosition;
            res = phased;
          } else {
            res = await importMaskFrames(vp, chunk, c.name, progress, true);
          }
          if (!res) return;
          segments += res.segmentCount;
          if (res.regrid) regrids.set(JSON.stringify(res.regrid), res.regrid);
          offset ??= res.offset;
          for (const key of Object.keys(rejected) as Array<keyof SegRejectCounts>) rejected[key] += res.rejected[key];
        },
        (info) => {
          if (info.totalBytes <= SEG_CONFIRM_BYTES || !confirmLarge) return true;
          return confirmLarge({ label: c.name, segments: info.segments, totalBytes: info.totalBytes });
        },
        c.sopInstanceUid,
      );
      if (r === null) {
        summary.cancelled = true; // この SEG は利用者が断った
        continue;
      }
      reasons = rejectReasons(rejected, offset);
      if (segments === 0 && totalRejected(rejected) === 0) reasons = [{ kind: "noForeground" }];
    } catch (e) {
      reasons = [readReason(e)];
    }
    summary.segments += segments;
    if (byPosition !== undefined && segments > 0) summary.byPosition = byPosition;
    summary.outcomes.push({ name: c.name, segments, reasons, ...(regrids.size ? { regrids: [...regrids.values()] } : {}) });
    onProgress?.((i + 1) / count);
  }
  return summary;
}
