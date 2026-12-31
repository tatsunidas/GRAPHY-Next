/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * MPR の窓で確定した AI のマスクを、塗り ROI の保存先へ書く。MPR は塗り ROI を持たないので、
 * 2D ビューアがシリーズを開くとき（開いていれば知らせを受けたとき）に読み戻す。
 */
import { imageLoader } from "@cornerstonejs/core";
import { sliceIndexOf, voxelVolumeMm3, type AiGrid } from "./aiSegGeometry";
import { BASELINE_KEY, saveBaseline } from "./aiMaskBaseline";
import { aiCustomOf, type AiMaskOrigin } from "./aiMaskOrigin";
import { announceMaskSaved } from "./externalMasks";
import { sopOfImageId, type MaskFramesInput } from "./maskFrames";
import { frameNumberOfImageId } from "./imageId";
import { planeOfImage } from "./maskOverlay";
import { countFrames, encodeFrames, type SavedMaskMeta } from "./maskPersistence";
import { saveMask } from "./maskPersistenceApi";
import { log } from "../log";

export interface MprSegSource {
  studyUid: string;
  seriesUid: string;
  patientKey: string;
  seriesLabel: string;
  c: number;
  t: number;
  /** 元のシリーズの画像（スライスの並びは問わない）。 */
  imageIds: string[];
}

export interface MaskSlice {
  sop: string;
  ipp: [number, number, number];
  k: number;
  /** 複数フレームの画像のときのフレーム番号（1 始まり）。 */
  frameNumber?: number | null;
}

function toBase64(u8: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, Array.from(u8.subarray(i, i + 0x8000)));
  return btoa(bin);
}

/** 格子のマスクを、元の画像ごとの平面にする。前景のあるスライスに元の画像が無ければ null。純関数。 */
export function framesFromGrid(grid: AiGrid, mask: Uint8Array, slices: readonly MaskSlice[], label: string): MaskFramesInput | null {
  const [nx, ny, nz] = grid.dims;
  const size = nx * ny;
  const byK = new Map(slices.map((s) => [s.k, s]));
  const frames: MaskFramesInput["segments"][number]["frames"] = [];
  for (let k = 0; k < nz; k++) {
    const plane = mask.subarray(k * size, (k + 1) * size);
    if (!plane.some((v) => v !== 0)) continue;
    const s = byK.get(k);
    if (!s) return null;
    frames.push({
      referencedSopInstanceUid: s.sop,
      imagePositionPatient: s.ipp,
      ...(s.frameNumber != null ? { referencedFrameNumbers: [s.frameNumber] } : {}),
      mask: toBase64(plane),
    });
  }
  return { rows: ny, columns: nx, segments: [{ number: 1, label, color: null, frames }] };
}

export async function saveMprMask(
  source: MprSegSource,
  grid: AiGrid,
  mask: Uint8Array,
  roi: { label: string; note: string; origin: AiMaskOrigin },
): Promise<{ ok: true } | { ok: false; error: string }> {
  await Promise.all(source.imageIds.map((id) => imageLoader.loadAndCacheImage(id).catch(() => null)));
  const slices: MaskSlice[] = [];
  for (const id of source.imageIds) {
    const plane = planeOfImage(id);
    const sop = sopOfImageId(id);
    const k = plane ? sliceIndexOf(grid, plane) : null;
    if (!plane || !sop || k === null) continue;
    const p = plane.imagePositionPatient;
    slices.push({ sop, k, ipp: [Number(p[0]), Number(p[1]), Number(p[2])], frameNumber: frameNumberOfImageId(id) });
  }
  const frames = framesFromGrid(grid, mask, slices, roi.label);
  if (!frames) return { ok: false, error: "grid-mismatch-view" };
  if (countFrames(frames) === 0) return { ok: false, error: "empty-mask" };

  const custom = aiCustomOf(roi.origin);
  const baseline = crypto.randomUUID();
  try {
    await saveBaseline(baseline, frames, voxelVolumeMm3(grid));
    custom[BASELINE_KEY] = baseline;
  } catch (e) {
    log.warn("mask baseline not kept", e); // ROI は作る。直した量は記録されない
  }
  const scope = { studyUid: source.studyUid, seriesUid: source.seriesUid, z: "all" as const, c: source.c, t: source.t };
  const meta: SavedMaskMeta = {
    patientKey: source.patientKey,
    label: roi.label,
    description: roi.note,
    seriesLabel: source.seriesLabel,
    scope,
    origin: scope,
    custom,
    segments: [1],
    segmentLabels: { "1": roi.label },
  };
  await saveMask(crypto.randomUUID(), {
    patientKey: source.patientKey,
    seriesUid: source.seriesUid,
    frameCount: countFrames(frames),
    version: null,
    meta: JSON.stringify(meta),
    frames: await encodeFrames(frames),
  });
  announceMaskSaved({ patientKey: source.patientKey, seriesUid: source.seriesUid });
  return { ok: true };
}
