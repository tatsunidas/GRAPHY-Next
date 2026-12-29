/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * AI の計算で得たマスク（送った画像の格子の 0/1）を、表示中のタイルの新しい塗り ROI にする。
 * 取り消し・やり直しに載せ、SEG に書き出すときの来歴を持たせる。
 */
import { getRenderingEngines } from "@cornerstonejs/core";
import { segmentation as csSeg } from "@cornerstonejs/tools";
import type { AiGrid } from "./aiSegGeometry";
import { aiCustomOf, type AiMaskOrigin } from "./aiMaskOrigin";
import { recordMaskCreate } from "./deleteUndo";
import { extractMaskFrames, importLabelVolume } from "./maskFrames";
import { BASELINE_KEY, saveBaseline } from "./aiMaskBaseline";
import { voxelVolumeMm3 } from "./aiSegGeometry";
import { log } from "../log";
import { deleteRoiMaskMeta, getRoiMaskMeta, setRoiMaskMeta } from "./roiMaskStore";

export async function createAiMaskRoi(
  viewportId: string,
  grid: AiGrid,
  mask: Uint8Array,
  /** {@code trackEdits}: 確定した時点のマスクを残し、SEG に保存するとき直した量を記録する。 */
  roi: { label: string; note: string; origin: AiMaskOrigin; trackEdits?: boolean },
): Promise<{ ok: true; segmentationId: string } | { ok: false; error: string }> {
  const vp = (getRenderingEngines() ?? []).flatMap((e) => e.getViewports()).find((v) => v.id === viewportId);
  if (!vp) return { ok: false, error: "no-viewport" };
  const made = await importLabelVolume(
    vp as unknown as Record<string, unknown>,
    { dims: grid.dims, ipp: grid.ipp, sliceStep: grid.sliceStep, data: mask, table: [{ value: 1, label: roi.label }] },
    roi.label,
  );
  if ("error" in made) return { ok: false, error: made.error.startsWith("no labels") ? "empty-mask" : "grid-mismatch-view" };
  const segId = made.segmentationId;
  setRoiMaskMeta(segId, { description: roi.note, custom: { ...getRoiMaskMeta(segId)?.custom, ...aiCustomOf(roi.origin) } });
  if (roi.trackEdits) {
    const id = crypto.randomUUID();
    const frames = extractMaskFrames(segId);
    try {
      if (!frames) throw new Error("no frames");
      await saveBaseline(id, frames, voxelVolumeMm3(grid));
      setRoiMaskMeta(segId, { custom: { ...getRoiMaskMeta(segId)?.custom, [BASELINE_KEY]: id } });
    } catch (e) {
      log.warn("mask baseline not kept", e); // ROI は作る。直した量は記録されない
    }
  }
  recordMaskCreate(segId, () => {
    csSeg.removeSegmentation(segId);
    deleteRoiMaskMeta(segId);
    vp.render();
  });
  vp.render();
  return { ok: true, segmentationId: segId };
}
