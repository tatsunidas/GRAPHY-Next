/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 線量の読み出しとガンマ解析の host API。新しい計算は無く、`viewer/doseLoader` と `viewer/gamma` の口。
 * 合否の基準（許容値・正規化）は呼ぶ側が必ず渡す。本体は既定値を持たない。
 */
import { doseUnreadableReason, listRtDoses, loadDose, type RtDoseSummary } from "../viewer/doseLoader";
import type { GammaSpec, GammaSummary } from "../viewer/gamma/gammaCore";
import { runGammaVolume } from "../viewer/gamma/runGammaVolume";
import type { PluginVolumeGrid } from "./pluginTypes";

export interface PluginRtDoseRef {
  studyUid: string;
  seriesUid: string;
}

export type PluginRtDoseSummary = RtDoseSummary;

/** ガンマ解析に渡す線量の格子（並び・`indexToWorld` は `loadVolume` と同じ）。 */
export interface PluginDoseGrid {
  data: Float32Array;
  dims: [number, number, number];
  spacing: [number, number, number];
  indexToWorld: number[];
  worldToIndex: number[];
  /** "relative" は Gy ではない。 */
  unit: "Gy" | "relative";
  frameOfReferenceUid: string;
}

export interface PluginDoseVolume extends PluginDoseGrid {
  maxDose: number;
  studyUid: string;
  seriesUid: string;
  summary: PluginRtDoseSummary;
}

/** `reason` は読めない理由の語（`rtdose.scaling` など）。通信などの失敗は例外になる。 */
export type PluginRtDoseReadResult = { ok: true; dose: PluginDoseVolume } | { ok: false; reason: string };

export interface PluginGammaSpec {
  /** 参照。ガンマはこの格子の点ごとに求める。 */
  reference: PluginDoseGrid;
  evaluated: PluginDoseGrid;
  doseDifferencePercent: number;
  distanceToAgreementMm: number;
  normalization: GammaSpec["normalization"];
  cutoffPercentOfReference?: number;
  /** 探索の上限（半径 = maxGamma × 距離許容）。1 以上。 */
  maxGamma: number;
  /** 探索の刻み mm。 */
  stepMm: number;
}

export type PluginGammaSummary = GammaSummary;

/** ボクセルごとのガンマ値。格子は参照と同じで、`data` の並びは `loadVolume` と同じ。 */
export interface PluginGammaVolume extends PluginVolumeGrid {
  /** 数えなかった点（カットオフ未満・評価分布の外）は NaN。`maxGamma` を超える値は `maxGamma`。 */
  data: Float32Array;
  frameOfReferenceUid: string;
}

/** `reason`: `gamma.parameter` / `gamma.grid` / `gamma.frameOfReference` / `gamma.units` / `gamma.aborted` / `gamma.failed`。 */
export type PluginGammaResult = { ok: true; summary: PluginGammaSummary; gamma: PluginGammaVolume } | { ok: false; reason: string };

export function listPluginRtDoses(ref: PluginRtDoseRef): Promise<PluginRtDoseSummary[]> {
  return listRtDoses(ref.studyUid, ref.seriesUid);
}

export async function loadPluginRtDose(ref: PluginRtDoseRef, sopInstanceUid?: string): Promise<PluginRtDoseReadResult> {
  try {
    const d = await loadDose(ref.studyUid, ref.seriesUid, sopInstanceUid);
    const v = d.volume;
    return {
      ok: true,
      dose: {
        data: v.data,
        dims: [v.dims[0], v.dims[1], v.dims[2]],
        spacing: [v.spacing[0], v.spacing[1], v.spacing[2]],
        indexToWorld: Array.from(v.indexToWorld),
        worldToIndex: Array.from(v.worldToIndex),
        unit: d.unit,
        frameOfReferenceUid: d.frameOfReferenceUid,
        maxDose: d.maxDose,
        studyUid: ref.studyUid,
        seriesUid: ref.seriesUid,
        summary: d.summary,
      },
    };
  } catch (error) {
    const reason = doseUnreadableReason(error);
    if (reason) return { ok: false, reason };
    throw error;
  }
}

const isMatrix = (m: unknown) => Array.isArray(m) && m.length === 16 && m.every((x) => Number.isFinite(x));

function gammaInput(d: PluginDoseGrid): GammaSpec["reference"] {
  return {
    volume: {
      data: d.data,
      dims: d.dims,
      spacing: d.spacing,
      indexToWorld: Float64Array.from(d.indexToWorld),
      worldToIndex: Float64Array.from(d.worldToIndex),
    },
    unit: d.unit,
    frameOfReferenceUid: d.frameOfReferenceUid,
  };
}

export async function computePluginGamma(
  spec: PluginGammaSpec,
  onProgress?: (fraction: number) => void,
  signal?: AbortSignal,
): Promise<PluginGammaResult> {
  const grids = [spec?.reference, spec?.evaluated];
  if (grids.some((g) => !g?.data || !g.dims || !g.spacing || !isMatrix(g.indexToWorld) || !isMatrix(g.worldToIndex))) {
    return { ok: false, reason: "gamma.grid" };
  }
  try {
    // 欠けた許容値はそのまま渡し、計算の側で断る（ここで埋めない）。
    const { gamma, summary } = await runGammaVolume(
      { ...spec, reference: gammaInput(spec.reference), evaluated: gammaInput(spec.evaluated) },
      onProgress,
      signal,
    );
    const { dims, spacing, indexToWorld, worldToIndex, frameOfReferenceUid } = spec.reference;
    return {
      ok: true,
      summary,
      gamma: {
        data: gamma,
        dims: [dims[0], dims[1], dims[2]],
        spacing: [spacing[0], spacing[1], spacing[2]],
        indexToWorld: [...indexToWorld],
        worldToIndex: [...worldToIndex],
        frameOfReferenceUid,
      },
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : "";
    if (reason.startsWith("gamma.")) return { ok: false, reason };
    throw error;
  }
}
