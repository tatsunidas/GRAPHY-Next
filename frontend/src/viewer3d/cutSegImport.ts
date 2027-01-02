/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 保存した DICOM SEG（切り取りの記録）を、表示中のボリュームの切り取りとして適用する。
 *
 * ● フレームは `referencedSopInstanceUid` で体積のスライス（`sopToK`）に載せる。**体積に無い SOP のフレームが 1 つでもあれば
 *   適用しない**（一部だけ切れた状態を黙って作らない）。
 * ● 面の向き・行列数・画素間隔が体積と違えば、患者座標でそろえ直す（取り込みと同じ規則）。当てられないフレームがあれば適用しない。
 * ● 1 セグメントの SEG（または label が「3D Cut (removed)」のセグメントがある SEG）だけを受ける。
 */
import { fetchSeries, readDicomSegMerged, type SegImportResult, type SegImportSegment, type Series } from "../api";
import { CUT_SEG_LABEL } from "./cutSegExport";
import { gridIndexOfRef } from "../viewer/depthVolume";
import type { VolumeGeom } from "../viewer/labelVolume";
import { framesOfOneTime, placeFrameOnVolume } from "../viewer/maskFrames";
import type { RegridInfo } from "../viewer/segRegrid";
import type { SegRejectCounts } from "../viewer/segFramePlacement";

export type CutSegApplyFail =
  | "multi-segment" // 切り取りのセグメントを 1 つに決められない
  | "grid" // 面内の大きさが体積と違い、そろえ直す情報も無い
  | "placement" // 患者座標で当てられないフレームがある（`why`）
  | "frames-outside" // 体積に無いスライスのフレームがある
  | "empty"; // 前景が無い

export type CutSegMask =
  | { ok: true; mask: Uint8Array; foregroundVoxels: number; regrid?: RegridInfo }
  | { ok: false; reason: CutSegApplyFail; detail?: string; why?: keyof SegRejectCounts; frames?: number; offset?: [number, number] };

/** 適用するセグメントを決める。 */
export function pickCutSegment(r: SegImportResult): SegImportSegment | null {
  if (r.segments.length === 1) return r.segments[0];
  const cuts = r.segments.filter((s) => s.label === CUT_SEG_LABEL);
  return cuts.length === 1 ? cuts[0] : null;
}

/** SEG のセグメントを、表示の格子（z-major・1＝切る）の 0/1 配列にする。 */
export function segToDisplayMask(
  r: SegImportResult,
  geom: VolumeGeom,
  sopToK: ReadonlyMap<string, number>,
  imageFrameOfReferenceUid?: string | null,
): CutSegMask {
  const seg = pickCutSegment(r);
  if (!seg) return { ok: false, reason: "multi-segment" };
  const [nx, ny, nz] = geom.dims;
  const mask = new Uint8Array(nx * ny * nz);
  let fg = 0;
  let outside = 0;
  let regrid: RegridInfo | undefined;
  let why: keyof SegRejectCounts | undefined;
  let refused = 0;
  let offset: [number, number] | undefined;
  for (const f of framesOfOneTime(seg.frames, sopToK)) {
    const ks = gridIndexOfRef(sopToK, f.referencedSopInstanceUid, f.referencedFrameNumbers);
    if (!ks.length || ks.some((k) => k < 0 || k >= nz)) {
      outside++;
      continue;
    }
    const placed = placeFrameOnVolume(f, r, geom, { sopToK, imageFrameOfReferenceUid });
    if (placed.reject === "sizeMismatch") return { ok: false, reason: "grid", detail: `${r.columns}×${r.rows} / ${nx}×${ny}` };
    if (placed.reject) {
      why ??= placed.reject;
      refused++;
      offset ??= placed.offset;
      continue;
    }
    regrid ??= placed.regrid;
    for (const { k, plane } of placed.planes) {
      const base = k * nx * ny;
      for (let i = 0; i < plane.length; i++) {
        if (plane[i]) {
          mask[base + i] = 1;
          fg++;
        }
      }
    }
  }
  if (why) return { ok: false, reason: "placement", why, frames: refused, ...(offset ? { offset } : {}) };
  if (outside > 0) return { ok: false, reason: "frames-outside", detail: String(outside) };
  if (fg === 0) return { ok: false, reason: "empty" };
  return { ok: true, mask, foregroundVoxels: fg, ...(regrid ? { regrid } : {}) };
}

/** スタディにある SEG シリーズ（切り取りの候補）。「3D Cut」で始まるものを先に。 */
export async function listCutSegCandidates(studyUid: string): Promise<Series[]> {
  const all = await fetchSeries(studyUid);
  const segs = all.filter((s) => s.modality === "SEG");
  const isCut = (s: Series) => (s.seriesDescription ?? "").startsWith("3D Cut");
  return [...segs.filter(isCut), ...segs.filter((s) => !isCut(s))];
}

/** SEG を読み、適用する 0/1 配列にする。 */
export async function loadCutSegMask(
  studyUid: string,
  seriesUid: string,
  geom: VolumeGeom,
  sopToK: ReadonlyMap<string, number>,
  imageFrameOfReferenceUid?: string | null,
): Promise<CutSegMask> {
  const r = (await readDicomSegMerged(studyUid, seriesUid)) ?? { rows: 0, columns: 0, segments: [] };
  return segToDisplayMask(r, geom, sopToK, imageFrameOfReferenceUid);
}
