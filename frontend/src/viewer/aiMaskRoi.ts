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
import { importLabelVolume } from "./maskFrames";
import { deleteRoiMaskMeta, getRoiMaskMeta, setRoiMaskMeta } from "./roiMaskStore";

export async function createAiMaskRoi(
  viewportId: string,
  grid: AiGrid,
  mask: Uint8Array,
  roi: { label: string; note: string; origin: AiMaskOrigin },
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
  recordMaskCreate(segId, () => {
    csSeg.removeSegmentation(segId);
    deleteRoiMaskMeta(segId);
    vp.render();
  });
  vp.render();
  return { ok: true, segmentationId: segId };
}
