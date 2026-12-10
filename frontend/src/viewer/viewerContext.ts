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
}

const byViewport = new Map<string, ViewerContext>();

export function setViewerContext(viewportId: string, ctx: ViewerContext): void {
  byViewport.set(viewportId, ctx);
}

export function getViewerContext(viewportId: string): ViewerContext | undefined {
  return byViewport.get(viewportId);
}

export function clearViewerContext(viewportId: string): void {
  byViewport.delete(viewportId);
}
