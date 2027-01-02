/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import type { StudyFilters } from "../api";
import { formatDicomDate } from "../i18n/dateFormat";

type Translate = (key: string) => string;

export interface EmptyConditions {
  /** 使っている検索条件（「項目: 値」）。 */
  lines: string[];
  /** 検査日の条件がある。 */
  hasPeriod: boolean;
}

/**
 * 一覧が 0 件のときに出す検索条件。検索条件が何も無い一覧と、UID を名指しした一覧（アルバム・取り込み直後）は null。
 *
 * @param today 今日（YYYYMMDD）。
 */
export function emptyConditions(filters: StudyFilters, today: string, t: Translate): EmptyConditions | null {
  if (filters.studyInstanceUid) return null;
  const lines: string[] = [];
  const add = (label: string, value: string) => lines.push(`${label}: ${value}`);
  const { studyDateFrom: from, studyDateTo: to } = filters;
  const hasPeriod = !!(from || to);
  if (hasPeriod) {
    const range = [from ? formatDicomDate(from) : "", "〜", to ? formatDicomDate(to) : ""].filter(Boolean).join(" ");
    add(t("main.search.studyDate"), from === today && to === today ? `${range}${t("study.empty.today")}` : range);
  }
  const matched = (v: string, match: StudyFilters["patientIdMatch"]) =>
    match && match !== "contains" ? `${v}（${t(`patientMatch.hint.${match}`)}）` : v;
  if (filters.patientId) add(t("field.patientId"), matched(filters.patientId, filters.patientIdMatch));
  if (filters.patientName) {
    const name = matched(filters.patientName, filters.patientNameMatch);
    add(t("field.patientName"), filters.fuzzyName ? `${name}${t("study.empty.fuzzy")}` : name);
  }
  if (filters.modality) add(t("field.modality"), filters.modality.split(",").join(", "));
  if (filters.accessionNumber) add(t("main.search.accession"), filters.accessionNumber);
  if (filters.patientSex) add(t("main.search.sex"), filters.patientSex);
  if (filters.patientBirthDate) add(t("main.search.birth"), filters.patientBirthDate);
  if (filters.missingPatientInfo) lines.push(t("dbadmin.search.onlyMissing"));
  return lines.length > 0 ? { lines, hasPeriod } : null;
}
