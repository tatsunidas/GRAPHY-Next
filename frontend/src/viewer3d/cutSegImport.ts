/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 保存した DICOM SEG（切り取りの記録）を、表示中のボリュームの切り取りとして適用する。
 *
 * ● フレームは `referencedSopInstanceUid` で体積のスライス（`sopToK`）に載せる。**体積に無い SOP のフレームが 1 つでもあれば
 *   適用しない**（一部だけ切れた状態を黙って作らない）。
 * ● 1 セグメントの SEG（または label が「3D Cut (removed)」のセグメントがある SEG）だけを受ける。
 */
import { fetchSeries, readDicomSegMerged, type SegImportResult, type SegImportSegment, type Series } from "../api";
import { CUT_SEG_LABEL } from "./cutSegExport";
import { gridIndexOfRef } from "../viewer/depthVolume";

export type CutSegApplyFail =
  | "multi-segment" // 切り取りのセグメントを 1 つに決められない
  | "grid" // 面内の大きさが体積と違う
  | "frames-outside" // 体積に無いスライスのフレームがある
  | "empty"; // 前景が無い

export type CutSegMask = { ok: true; mask: Uint8Array; foregroundVoxels: number } | { ok: false; reason: CutSegApplyFail; detail?: string };

/** 適用するセグメントを決める。 */
export function pickCutSegment(r: SegImportResult): SegImportSegment | null {
  if (r.segments.length === 1) return r.segments[0];
  const cuts = r.segments.filter((s) => s.label === CUT_SEG_LABEL);
  return cuts.length === 1 ? cuts[0] : null;
}

function base64ToU8(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** SEG のセグメントを、表示の格子（z-major・1＝切る）の 0/1 配列にする。 */
export function segToDisplayMask(r: SegImportResult, dims: [number, number, number], sopToK: ReadonlyMap<string, number>): CutSegMask {
  const seg = pickCutSegment(r);
  if (!seg) return { ok: false, reason: "multi-segment" };
  const [nx, ny, nz] = dims;
  if (r.columns !== nx || r.rows !== ny) return { ok: false, reason: "grid", detail: `${r.columns}×${r.rows} / ${nx}×${ny}` };
  const mask = new Uint8Array(nx * ny * nz);
  let fg = 0;
  let outside = 0;
  for (const f of seg.frames) {
    const ks = gridIndexOfRef(sopToK, f.referencedSopInstanceUid, f.referencedFrameNumbers);
    if (!ks.length || ks.some((k) => k < 0 || k >= nz)) {
      outside++;
      continue;
    }
    const plane = base64ToU8(f.mask);
    if (plane.length !== nx * ny) return { ok: false, reason: "grid", detail: `${plane.length} / ${nx * ny}` };
    for (const k of ks) {
      const base = k * nx * ny;
      for (let i = 0; i < plane.length; i++) {
        if (plane[i]) {
          mask[base + i] = 1;
          fg++;
        }
      }
    }
  }
  if (outside > 0) return { ok: false, reason: "frames-outside", detail: String(outside) };
  if (fg === 0) return { ok: false, reason: "empty" };
  return { ok: true, mask, foregroundVoxels: fg };
}

/** スタディにある SEG シリーズ（切り取りの候補）。「3D Cut」で始まるものを先に。 */
export async function listCutSegCandidates(studyUid: string): Promise<Series[]> {
  const all = await fetchSeries(studyUid);
  const segs = all.filter((s) => s.modality === "SEG");
  const isCut = (s: Series) => (s.seriesDescription ?? "").startsWith("3D Cut");
  return [...segs.filter(isCut), ...segs.filter((s) => !isCut(s))];
}

/** SEG を読み、適用する 0/1 配列にする。 */
export async function loadCutSegMask(studyUid: string, seriesUid: string, dims: [number, number, number], sopToK: ReadonlyMap<string, number>): Promise<CutSegMask> {
  return segToDisplayMask((await readDicomSegMerged(studyUid, seriesUid)) ?? { rows: 0, columns: 0, segments: [] }, dims, sopToK);
}
