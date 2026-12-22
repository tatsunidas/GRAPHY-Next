/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { getRenderingEngine } from "@cornerstonejs/core";
import { ENGINE_ID } from "./Viewer2D";
import { viewportIdsOfMask } from "./segmentation";
import { emitRoiReveal } from "./roiReveal";
import { sopOfImageId } from "./roiRestore";
import { frameOfImageId } from "./imageId";
import { nearestPainted, stepPainted } from "./maskSliceNav";
import type { MaskSliceSummary } from "./roi3d";

/** 塗り ROI を載せているタイルの、表示中のスライスの添字（マスクの元画像の並びで）。タイルが無い・並びに無いときは null。 */
export function currentMaskZ(maskId: string, sourceIds: readonly string[]): number | null {
  const engine = getRenderingEngine(ENGINE_ID);
  for (const vpId of viewportIdsOfMask(maskId)) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const cur = (engine?.getViewport(vpId) as any)?.getCurrentImageId?.() as string | undefined;
    const z = cur ? sourceIds.indexOf(cur) : -1;
    if (z >= 0) return z;
  }
  return null;
}

function goTo(sourceIds: readonly string[], z: number): void {
  const id = sourceIds[z];
  const sop = id ? sopOfImageId(id) : undefined;
  if (sop) emitRoiReveal({ sopInstanceUid: sop, frame: frameOfImageId(id) });
}

/** 行のクリック: 表示中に塗りが無ければ最寄りの塗ったスライスへ。 */
export function revealNearestPainted(maskId: string, sum: MaskSliceSummary): void {
  const cur = currentMaskZ(maskId, sum.sourceIds);
  if (cur === null) return;
  const z = nearestPainted(sum.paintedZ, cur);
  if (z !== null) goTo(sum.sourceIds, z);
}

/** ◀ ▶: 前後の塗ったスライスへ。移れたら true。 */
export function stepToPainted(maskId: string, sum: MaskSliceSummary, dir: -1 | 1): boolean {
  const cur = currentMaskZ(maskId, sum.sourceIds);
  if (cur === null) return false;
  const z = stepPainted(sum.paintedZ, cur, dir);
  if (z === null) return false;
  goTo(sum.sourceIds, z);
  return true;
}
