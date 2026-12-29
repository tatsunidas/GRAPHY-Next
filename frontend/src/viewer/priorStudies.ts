/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 前回検査の候補と、並べるシリーズの選び方（純関数）。
 *
 * 患者の一致は呼び出し側が `patientStudies.fetchStudiesOfPatient`（患者 ID の完全一致）で済ませる。
 * ここでは患者 ID が空の検査を対象にしないことと、念のための ID の一致も確かめる。
 */
import type { Series, Study } from "../api";
import { normalizeText } from "../viewer2d/hangingProtocol";

/** 検査日を 8 桁の数字にする。読めなければ null。 */
export function dateKey(studyDate: string | null | undefined): string | null {
  const d = (studyDate ?? "").replace(/[-./]/g, "");
  return /^\d{8}$/.test(d) ? d : null;
}

/** 2 つの検査日の差（日）。 */
export function daysBetween(older: string, newer: string): number {
  const utc = (s: string) => Date.UTC(Number(s.slice(0, 4)), Number(s.slice(4, 6)) - 1, Number(s.slice(6, 8)));
  return Math.round((utc(newer) - utc(older)) / 86_400_000);
}

const modalitiesOf = (s: Study): string[] => (s.modalities?.length ? s.modalities : s.modality ? [s.modality] : []);

/** 今回より前の日付で、同じモダリティを持つ、同じ患者 ID の検査。新しい順。 */
export function priorCandidates(studies: readonly Study[], current: Study, modality: string): Study[] {
  const now = dateKey(current.studyDate);
  if (!current.patientId || !now || !modality) return [];
  return studies
    .filter((s) => {
      const d = dateKey(s.studyDate);
      return (
        s.patientId === current.patientId &&
        s.studyInstanceUid !== current.studyInstanceUid &&
        d !== null &&
        d < now &&
        modalitiesOf(s).includes(modality)
      );
    })
    .sort((a, b) => (dateKey(b.studyDate) as string).localeCompare(dateKey(a.studyDate) as string));
}

export interface SeriesShape {
  readonly series: Series;
  /** スライスの法線。幾何が無ければ null。 */
  readonly normal: readonly [number, number, number] | null;
  /** 隣り合うスライスの間隔（mm）。分からなければ null。 */
  readonly spacingMm: number | null;
  readonly slices: number;
}

/**
 * 今回のシリーズに対応する前回のシリーズ。同じモダリティで、断面の向きが近いもの（法線のなす角が 45°未満）から、
 * 説明が同じ → 間隔が近い → 枚数が多い → 番号が小さい の順で選ぶ。位置合わせに体積が要るので 2 枚以上。
 */
export function choosePriorSeries(current: SeriesShape, candidates: readonly SeriesShape[]): SeriesShape | null {
  const desc = (s: SeriesShape) => normalizeText(s.series.seriesDescription ?? "");
  const gap = (s: SeriesShape) =>
    current.spacingMm == null || s.spacingMm == null ? Number.POSITIVE_INFINITY : Math.abs(s.spacingMm - current.spacingMm);
  const usable = candidates.filter((c) => {
    if (c.series.modality !== current.series.modality || c.slices < 2 || !c.normal || !current.normal) return false;
    const d = c.normal[0] * current.normal[0] + c.normal[1] * current.normal[1] + c.normal[2] * current.normal[2];
    return Math.abs(d) > Math.SQRT1_2;
  });
  const same = (s: SeriesShape) => (desc(s) !== "" && desc(s) === desc(current) ? 0 : 1);
  usable.sort((a, b) => {
    const ga = gap(a);
    const gb = gap(b);
    return (
      same(a) - same(b) ||
      (ga === gb ? 0 : ga < gb ? -1 : 1) ||
      b.slices - a.slices ||
      (a.series.seriesNumber ?? 1e9) - (b.series.seriesNumber ?? 1e9)
    );
  });
  return usable[0] ?? null;
}
