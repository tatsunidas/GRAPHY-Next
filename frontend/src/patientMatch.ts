/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 患者検索の一致の方式（部分・前方・完全）。ID と氏名で別々に選び、この PC に記憶する。
// どれも大文字・小文字を区別しない。利用者が打つ検索のためのもので、患者を 1 人に決める所は patientStudies.ts を使う。
import { useState } from "react";
import type { StudyFilters } from "./api";

export const MATCH_MODES = ["contains", "prefix", "exact"] as const;
export type MatchMode = (typeof MATCH_MODES)[number];

export interface PatientMatch {
  id: MatchMode;
  name: MatchMode;
}

export const PATIENT_MATCH_STORAGE_KEY = "graphy.patientMatch";
export const DEFAULT_PATIENT_MATCH: PatientMatch = { id: "contains", name: "contains" };

export const toMatchMode = (v: unknown): MatchMode =>
  MATCH_MODES.includes(v as MatchMode) ? (v as MatchMode) : "contains";

export function parsePatientMatch(raw: string | null): PatientMatch {
  try {
    const o = JSON.parse(raw ?? "null") as Partial<PatientMatch> | null;
    return { id: toMatchMode(o?.id), name: toMatchMode(o?.name) };
  } catch {
    return DEFAULT_PATIENT_MATCH;
  }
}

/**
 * 検索の条件に方式を添える。入力のある欄で、部分一致以外を選んだときだけ送る
 * （既定のままなら、条件は今までと同じ形になる）。
 */
export function withPatientMatch(filters: StudyFilters, match: PatientMatch): StudyFilters {
  const { patientIdMatch: _id, patientNameMatch: _name, ...f } = filters;
  if (f.patientId && match.id !== "contains") (f as StudyFilters).patientIdMatch = match.id;
  if (f.patientName && match.name !== "contains") (f as StudyFilters).patientNameMatch = match.name;
  return f;
}

/** この PC に記憶した方式。利用者が選び直したとき（`choose`）だけ記憶を書き換える。 */
export function usePatientMatch() {
  const [match, setMatch] = useState<PatientMatch>(() => {
    try {
      return parsePatientMatch(localStorage.getItem(PATIENT_MATCH_STORAGE_KEY));
    } catch {
      return DEFAULT_PATIENT_MATCH;
    }
  });
  const choose = (patch: Partial<PatientMatch>) =>
    setMatch((cur) => {
      const next = { ...cur, ...patch };
      try {
        localStorage.setItem(PATIENT_MATCH_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // 記憶できなくても、この画面では効く
      }
      return next;
    });
  return { match, choose, setMatch };
}
