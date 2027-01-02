/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 3D の切り取り（投げ縄・ROI・骨の全操作の和集合）を DICOM SEG（BINARY・1 セグメント）にする要求の組み立て。
 *
 * ● 元シリーズの格子とボリュームの格子が**本当に一致するときだけ**書く（`matchGrid`。IPP を 0.1 mm で突き合わせる）。
 *   一致しなければ断る——ずれた SEG は「別の場所に塗られたマスク」になり、見ないと気付けない。
 * ● 全体の 0/1 配列は作らない（512×512×1427 で 374 MB）。スライスごとに面を作り、前景のあるスライスだけ送る。
 * ● 切り取りは表示用の記録で、診断用ではない（説明に書く）。元の画素と元のシリーズは変えない。
 */
import { exportDicomSeg, type SegExportRequest, type SegExportFrame } from "../api";
import { matchGrid, refGeometry } from "../plugins/pluginExportApi";
import { u8ToBase64 } from "../plugins/pluginExportCore";
import type { PluginExportGrid } from "../plugins/pluginTypes";
import type { VolumeGeom } from "../viewer/labelVolume";

export const CUT_SEG_DESCRIPTION = "3D Cut";
export const CUT_SEG_LABEL = "3D Cut (removed)";
const CUT_SEG_NOTE = "Removed region of a display-only 3D volume cut. Not for diagnostic use.";

export type CutSegFail =
  | "no-cuts" // 切り取りが 0 回
  | "empty" // 前景が 0
  | "no-reference" // 元シリーズが解決できない
  | "grid-mismatch" // 元シリーズの格子と合わない
  | "no-spacing" // 元シリーズに画素間隔の記録が無い
  | "cancelled";

export type CutSegPrepared =
  | { ok: true; request: SegExportRequest; foregroundVoxels: number; slices: number }
  | { ok: false; reason: CutSegFail; detail?: string };

export interface CutSegSource {
  studyUid: string;
  seriesUid: string;
  c?: number;
  t?: number;
}

/** 切り取りの読み出し口（`VolumeCutController` の一部）。 */
export interface RemovedSlices {
  geom: VolumeGeom;
  getOpsCount(): number;
  removedSlice(k: number): Uint8Array | null;
}

/** ボリュームの幾何 → 検査用の格子（患者座標 LPS・mm）。direction は列＝各添字軸の単位方向（行優先 3×3）。 */
export function gridOf(g: VolumeGeom): PluginExportGrid {
  const d = g.direction;
  const step = g.spacing[2];
  return {
    dims: g.dims,
    spacing: g.spacing,
    ipp: g.origin,
    iop: [d[0], d[3], d[6], d[1], d[4], d[7]],
    sliceStep: [d[2] * step, d[5] * step, d[8] * step],
  };
}

const count = (m: Uint8Array): number => {
  let n = 0;
  for (let i = 0; i < m.length; i++) n += m[i];
  return n;
};

/**
 * 保存の要求を組み立てる（保存はしない）。`onProgress` は 0〜1、`isCancelled` が真なら中断（何も残らない）。
 */
export async function prepareCutSegExport(
  src: CutSegSource,
  cut: RemovedSlices,
  onProgress?: (p: number) => void,
  isCancelled?: () => boolean,
): Promise<CutSegPrepared> {
  if (cut.getOpsCount() === 0) return { ok: false, reason: "no-cuts" };
  const geom = await refGeometry({ seriesUid: src.seriesUid, c: src.c, t: src.t }, src.studyUid);
  if (typeof geom === "string") return { ok: false, reason: "no-reference", detail: geom };
  const mismatch = matchGrid(geom, gridOf(cut.geom));
  if (mismatch) return { ok: false, reason: "grid-mismatch", detail: mismatch };
  if (!(geom.pixelSpacing[0] > 0 && geom.pixelSpacing[1] > 0)) return { ok: false, reason: "no-spacing" };

  const nz = cut.geom.dims[2];
  const frames: SegExportFrame[] = [];
  let foreground = 0;
  for (let k = 0; k < nz; k++) {
    const m = cut.removedSlice(k);
    if (m) {
      foreground += count(m);
      const { sopInstanceUid, ipp, frameNumber } = geom.slices[k];
      frames.push({ sopInstanceUid, imagePositionPatient: ipp, ...(frameNumber ? { frameNumber } : {}), mask: u8ToBase64(m) });
    }
    if (k % 16 === 15) {
      onProgress?.((k + 1) / nz);
      await new Promise((r) => setTimeout(r, 0));
      if (isCancelled?.()) return { ok: false, reason: "cancelled" };
    }
  }
  if (isCancelled?.()) return { ok: false, reason: "cancelled" };
  if (foreground === 0) return { ok: false, reason: "empty" };

  const step = Math.hypot(...gridOf(cut.geom).sliceStep);
  return {
    ok: true,
    foregroundVoxels: foreground,
    slices: frames.length,
    request: {
      studyInstanceUid: geom.studyUid,
      seriesInstanceUid: src.seriesUid,
      rows: geom.rows,
      columns: geom.columns,
      imageOrientationPatient: geom.iop,
      pixelSpacing: geom.pixelSpacing,
      sliceThickness: step > 0 ? step : 1,
      spacingBetweenSlices: step > 0 ? step : 0,
      frameOfReferenceUID: geom.frameOfReferenceUid,
      seriesDescription: CUT_SEG_DESCRIPTION,
      segments: [{ number: 1, label: CUT_SEG_LABEL, color: [255, 105, 0], description: CUT_SEG_NOTE, frames }],
      producer: null,
    },
  };
}

export type CutSegSaveOutcome =
  | { ok: true; seriesInstanceUid: string; foregroundVoxels: number; slices: number }
  | { ok: false; reason: CutSegFail | "save-failed"; detail?: string };

/** 組み立てて保存する（画面と MCP の共通の入口）。保存は 1 回の要求で、送り始めたら中止できない（送る前なら何も残らない）。 */
export async function saveCutSeg(
  src: CutSegSource,
  cut: RemovedSlices,
  onProgress?: (p: number) => void,
  isCancelled?: () => boolean,
  commit: (req: SegExportRequest) => Promise<{ seriesInstanceUid: string }> = exportDicomSeg,
): Promise<CutSegSaveOutcome> {
  const prepared = await prepareCutSegExport(src, cut, onProgress, isCancelled);
  if (!prepared.ok) return prepared;
  try {
    const r = await commit(prepared.request);
    return { ok: true, seriesInstanceUid: r.seriesInstanceUid, foregroundVoxels: prepared.foregroundVoxels, slices: prepared.slices };
  } catch (e) {
    return { ok: false, reason: "save-failed", detail: e instanceof Error ? e.message : String(e) };
  }
}
