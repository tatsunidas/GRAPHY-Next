/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** RT Plan の一覧に出す値。無い値は null のままにする（0 にしない）。 */
import { httpGet } from "../http";

export interface RtControlPoint {
  index: number | null;
  metersetWeight: number | null;
  gantryAngle: number | null;
  gantryRotation: string | null;
  collimatorAngle: number | null;
  couchAngle: number | null;
  energy: number | null;
  /** 装置の種類 → 位置 mm。 */
  positions: Record<string, number[]> | null;
}

export interface RtBeam {
  number: number | null;
  name: string | null;
  type: string | null;
  radiationType: string | null;
  dosimeterUnit: string | null;
  meterset: number | null;
  finalMetersetWeight: number | null;
  controlPoints: RtControlPoint[];
}

export interface RtPlan {
  sopInstanceUid: string;
  label: string | null;
  targetPrescriptionDoses: number[];
  fractionGroups: { number: number | null; fractions: number | null }[];
  beams: RtBeam[];
}

export const fetchRtPlans = (studyUid: string, seriesUid: string) =>
  httpGet<RtPlan[]>(`/api/dicom/rtplan?study=${encodeURIComponent(studyUid)}&series=${encodeURIComponent(seriesUid)}`);

/** 全ビームのモニタ値の合計。1 本でも分からなければ null（少ない合計を出さない）。 */
export function totalMeterset(beams: RtBeam[]): number | null {
  if (!beams.length || beams.some((b) => b.meterset === null)) return null;
  return beams.reduce((sum, b) => sum + b.meterset!, 0);
}

/** 制御点までの累積モニタ値。 */
export function cumulativeMeterset(beam: RtBeam, cp: RtControlPoint): number | null {
  if (beam.meterset === null || cp.metersetWeight === null || !beam.finalMetersetWeight) return null;
  return (beam.meterset * cp.metersetWeight) / beam.finalMetersetWeight;
}

/** 最初の制御点のジョーで決まる照射野 [幅, 高さ] mm。ジョーの記載が無ければ null。 */
export function jawField(beam: RtBeam): [number, number] | null {
  const p = beam.controlPoints[0]?.positions;
  const x = p?.ASYMX ?? p?.X;
  const y = p?.ASYMY ?? p?.Y;
  if (!x || !y || x.length < 2 || y.length < 2) return null;
  return [x[1] - x[0], y[1] - y[0]];
}
