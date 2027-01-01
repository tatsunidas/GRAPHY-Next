/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * base ビューポートの現在コンテキスト（患者・スタディ・シリーズ・現在 ZCT）。
 *
 * ROI/Mask 作成時に「どの患者・シリーズ・(z,c,t) で作られたか」を捕捉して
 * {@link ../viewer/roiMaskStore} のメタ（scope/patient）に紐付けるために、viewportId 単位で保持する。
 */
import type { ConcatPhases } from "./phaseRoi";
import { notifyPhaseView, registerPhaseStacks } from "./phaseStacks";

export interface ViewerContext {
  patientKey: string;
  studyUid: string;
  seriesUid: string;
  seriesLabel: string;
  c: number;
  t: number;
  z: number;
  /** チャンネル数・時相数と表示中の時相の名前（MCP の状態・時相移動用）。 */
  cCount?: number;
  tCount?: number;
  tLabel?: string;
  /** 連結表示のとき、連結後の (Z, T) → その画像の元のスタディ・シリーズ。ROI の紐付け先を元のシリーズにする。 */
  sourceAt?: (z: number, t: number) => { studyUid: string; seriesUid: string } | undefined;
  /** 時間連結のときだけ。ROI の scope と表示の規則は `phaseRoi.ts`。 */
  phases?: ConcatPhases;
  /** 時相が 2 つ以上のシリーズ（時間連結でない）の、時相ごとの画像の並び。 */
  phaseStacks?: ReadonlyArray<ReadonlyArray<string>>;
}

const byViewport = new Map<string, ViewerContext>();

export function setViewerContext(viewportId: string, ctx: ViewerContext): void {
  const had = !!byViewport.get(viewportId)?.phaseStacks;
  byViewport.set(viewportId, ctx);
  if (ctx.phaseStacks) registerPhaseStacks(ctx.phaseStacks);
  if (had !== !!ctx.phaseStacks) notifyPhaseView();
}

export function getViewerContext(viewportId: string): ViewerContext | undefined {
  return byViewport.get(viewportId);
}

/** この患者の時相のあるシリーズを、いまどこかのタイルに出しているか。 */
export const showsPhaseSeries = (patientKey: string): boolean =>
  [...byViewport.values()].some((c) => c.patientKey === patientKey && !!c.phaseStacks);

export function clearViewerContext(viewportId: string): void {
  const had = !!byViewport.get(viewportId)?.phaseStacks;
  byViewport.delete(viewportId);
  if (had) notifyPhaseView();
}
