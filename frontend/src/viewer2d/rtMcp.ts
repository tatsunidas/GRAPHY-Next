/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 外部 AI クライアントからの線量の解析（DVH・ガンマ）。読み取りと計算だけ。 */
import { metaData } from "@cornerstonejs/core";
import { doseUnreadableReason, loadDose } from "../viewer/doseLoader";
import { computeDvh, doseAtVolumePercent, voxelsAtLeast } from "../viewer/dvh/dvhCore";
import { runGamma } from "../viewer/gamma/runGamma";
import { collectRtStructRois } from "../viewer/rtstructExport";
import { collectPainted, type BridgeDeps } from "./assistantBridge";

/** ガンマの探索: 距離許容の 1/10 刻み、ガンマ 2 まで（合否は 1 で決まる）。 */
const STEPS_PER_DTA = 10;
const MAX_GAMMA = 2;
const CLOSED = ["CLOSED_PLANAR", "CLOSEDPLANAR_XOR"];

export type RtResult = { ok: true; data: unknown } | { ok: false; error: string };

/** 読めない線量は理由まで返す（`rt-unreadable:scaling` など。固定の語だけ）。 */
const failure = (e: unknown): RtResult => {
  const reason = doseUnreadableReason(e);
  if (reason) return { ok: false, error: `rt-unreadable:${reason.slice("rtdose.".length)}` };
  return { ok: false, error: String((e as Error)?.message).includes("frameOfReference") ? "rt-frame-mismatch" : "rt-failed" };
};

export async function executeRtDvh(deps: BridgeDeps, params: unknown, includeLabels: boolean): Promise<RtResult> {
  const p = params as { doseSeries: string; dVolumePercent?: number; vDose?: number };
  const uids = deps.readRois().flatMap((r) => ((r as { roiUid?: string }).roiUid ? [(r as { roiUid?: string }).roiUid!] : []));
  const masks = collectPainted(deps, deps.allTiles()).map((m) => ({ maskId: m.maskId, segIndex: m.segIndex }));
  const input = collectRtStructRois(uids, masks);
  const areas = input.rois.filter((r) => r.contours.some((c) => CLOSED.includes(c.geometricType ?? "CLOSED_PLANAR")));
  if (!areas.length || !input.studyUid) return { ok: false, error: "rt-no-roi" };
  try {
    const dose = await loadDose(input.studyUid, p.doseSeries);
    const inFrame = areas.filter((r) => r.forUid === dose.frameOfReferenceUid);
    if (!inFrame.length) return { ok: false, error: "rt-frame-mismatch" };
    const thickness = input.refImageId
      ? (metaData.get("imagePlaneModule", input.refImageId) as { sliceThickness?: number } | undefined)?.sliceThickness
      : undefined;
    const percent = p.dVolumePercent ?? 95;
    const structures = inFrame.map((r, index) => {
      const result = computeDvh(dose.volume, r.contours, thickness);
      return {
        index: index + 1,
        ...(includeLabels ? { name: r.name } : {}),
        voxels: result.voxels,
        volumeMl: result.voxels ? result.volumeMm3 / 1000 : null,
        min: result.min,
        mean: result.mean,
        max: result.max,
        partlyOutsideDose: result.partlyOutsideDose,
        d: { volumePercent: percent, dose: doseAtVolumePercent(result, percent) },
        ...(p.vDose === undefined ? {} : { v: { dose: p.vDose, volumePercent: result.voxels ? (voxelsAtLeast(result, p.vDose) * 100) / result.voxels : null } }),
      };
    });
    return { ok: true, data: { doseUnit: dose.unit, structures, otherFrameStructures: areas.length - inFrame.length } };
  } catch (e) {
    return failure(e);
  }
}

export async function executeRtGamma(params: unknown): Promise<RtResult> {
  const p = params as {
    study: string; referenceSeries: string; evaluatedSeries: string;
    doseDifferencePercent: number; distanceToAgreementMm: number; normalization: "global" | "local"; cutoffPercent?: number;
  };
  try {
    const reference = await loadDose(p.study, p.referenceSeries);
    const evaluated = await loadDose(p.study, p.evaluatedSeries);
    const cutoffPercent = p.cutoffPercent ?? 10;
    const summary = await runGamma({
      reference,
      evaluated,
      doseDifferencePercent: p.doseDifferencePercent,
      distanceToAgreementMm: p.distanceToAgreementMm,
      normalization: p.normalization === "global" ? { kind: "global", referenceDose: reference.maxDose } : { kind: "local" },
      cutoffPercentOfReference: cutoffPercent,
      maxGamma: MAX_GAMMA,
      stepMm: p.distanceToAgreementMm / STEPS_PER_DTA,
    });
    return {
      ok: true,
      data: {
        doseDifferencePercent: p.doseDifferencePercent,
        distanceToAgreementMm: p.distanceToAgreementMm,
        normalization: p.normalization,
        cutoffPercent,
        maxGamma: MAX_GAMMA,
        ...summary,
      },
    };
  } catch (e) {
    return failure(e);
  }
}
