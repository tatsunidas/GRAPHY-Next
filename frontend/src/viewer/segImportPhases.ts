/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 時相のあるシリーズへの DICOM SEG の取り込み。面を時相に振り分けて（`segPhasePlan`）、その時相の並びに書く。
 */
import { importMaskFrames, type MaskFramesInput } from "./maskFrames";
import { adoptPhaseMask, phasePlanes } from "./maskPhases";
import { notifyPhaseView } from "./phaseStacks";
import { emptyRejectCounts, type SegRejectCounts } from "./segFramePlacement";
import { planSegPhases } from "./segPhasePlan";
import { presentPhaseMask } from "./segmentation";
import type { RegridInfo } from "./segRegrid";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyObj = Record<string, any>;

export async function importPhasedSeg(
  vp: AnyObj,
  input: MaskFramesInput,
  label: string,
  stacks: ReadonlyArray<ReadonlyArray<string>>,
  current: number,
  onProgress?: (frac: number) => void,
): Promise<{ segmentationId: string; segmentCount: number; rejected: SegRejectCounts; regrid?: RegridInfo; offset?: [number, number]; byPosition?: number }> {
  const plan = planSegPhases(input, stacks, current);
  const parts = plan.mode === "shared" ? [[current, plan.groups.get(current)!] as const] : [...plan.groups];
  const rejected = emptyRejectCounts();
  const segments = new Set<number>();
  let segmentationId = "";
  let regrid: RegridInfo | undefined;
  let offset: [number, number] | undefined;
  for (const [k, [t, part]] of parts.entries()) {
    const progress = (frac: number) => onProgress?.((k + frac) / parts.length);
    const labelmapIds = segmentationId && plan.mode === "each" ? phasePlanes(segmentationId, t) : undefined;
    const res = await importMaskFrames(vp, part, label, progress, true, {
      stack: stacks[t],
      ...(labelmapIds ? { into: { segmentationId, labelmapIds } } : {}),
    });
    if (!res) continue;
    for (const key of Object.keys(rejected) as Array<keyof SegRejectCounts>) rejected[key] += res.rejected[key];
    regrid ??= res.regrid;
    offset ??= res.offset;
    if (!res.segmentCount) continue;
    part.segments.forEach((s) => segments.add(s.number));
    if (!segmentationId) {
      segmentationId = res.segmentationId;
      if (plan.mode !== "single") adoptPhaseMask(segmentationId, stacks, t, plan.mode);
    }
  }
  if (segmentationId) {
    presentPhaseMask(vp.id, vp.getImageIds() as string[]);
    notifyPhaseView();
  }
  return {
    segmentationId,
    segmentCount: segments.size,
    rejected,
    ...(regrid ? { regrid } : {}),
    ...(offset ? { offset } : {}),
    ...(plan.byPosition ? { byPosition: current + 1 } : {}),
  };
}
