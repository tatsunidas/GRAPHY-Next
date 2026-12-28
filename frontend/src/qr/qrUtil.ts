/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import type { StudyFilters } from "../api";
import { formatDicomDate } from "../i18n/dateFormat";

/** 保存済み状態。none=未保存 / partial=一部 / full=全件 / unknown=判定不能。 */
export type StoredStatus = "none" | "partial" | "full" | "unknown";

/** ローカル/PACS の保存件数と C-FIND の期待件数から保存済み状態を判定する。 */
export function storedStatusOf(stored: number, expected: number): StoredStatus {
  if (expected <= 0) return stored > 0 ? "full" : "unknown";
  if (stored <= 0) return "none";
  if (stored >= expected) return "full";
  return "partial";
}

/** "YYYYMMDD" を Date に。不正なら null。 */
function parseDicomDate(d: string | null | undefined): Date | null {
  if (!d) return null;
  const s = d.replace(/[^0-9]/g, "");
  if (s.length < 8) return null;
  const y = Number(s.slice(0, 4));
  const m = Number(s.slice(4, 6));
  const day = Number(s.slice(6, 8));
  if (!y || !m || !day) return null;
  return new Date(y, m - 1, day);
}

/** 検査日と生年月日から検査時点の満年齢を算出（"045Y" 風ではなく整数歳）。算出不能なら null。 */
export function ageAt(studyDate: string | null, birthDate: string | null): number | null {
  const study = parseDicomDate(studyDate);
  const birth = parseDicomDate(birthDate);
  if (!study || !birth) return null;
  let age = study.getFullYear() - birth.getFullYear();
  const beforeBirthday =
    study.getMonth() < birth.getMonth() ||
    (study.getMonth() === birth.getMonth() && study.getDate() < birth.getDate());
  if (beforeBirthday) age -= 1;
  return age >= 0 && age < 200 ? age : null;
}

/** DICOM DA を設定の書式にする（表示用）。空は空文字、形式に合わない値は元のまま。 */
export function fmtDate(d: string | null | undefined): string {
  return d ? formatDicomDate(d) : "";
}

/** 1 回の検索で分けて C-FIND するモダリティの最大数（PACS への問い合わせ回数の上限）。 */
export const MAX_QR_MODALITIES = 8;

/** 取得の結果の区分。警告だけ（失敗 0）は「一部が失敗」と言わない。件数が不明なら unknown。 */
export type RetrieveOutcome = "ok" | "warning" | "partial" | "unknown";

export function retrieveOutcome(s: import("../api").QrSubOperations | null | undefined): RetrieveOutcome {
  if (!s || s.failed == null || s.warning == null) return "unknown";
  if (s.failed > 0) return "partial";
  if (s.warning > 0) return "warning";
  return "ok";
}


/** 選ばれたモダリティを値の列へ（空・重複・大文字小文字の違いを除く）。 */
export function modalityValues(f: StudyFilters | null): string[] {
  const out: string[] = [];
  for (const raw of (f?.modality ?? "").split(",")) {
    const v = raw.trim().toUpperCase();
    if (v && !out.includes(v)) out.push(v);
  }
  return out;
}

/**
 * 性別・生年月日は任意の照合キーで、相手が黙って無視して全件を返すことがある。返った行のうち、
 * 属性が載っていて条件に合わないものを外す（載っていない行は確かめようがないので残す）。
 */
export function recheckPatientKeys<T extends { patientSex?: string | null; patientBirthDate?: string | null }>(
  rows: T[],
  f: StudyFilters | null,
): T[] {
  const sex = f?.patientSex;
  const birth = f?.patientBirthDate;
  if (!sex && !birth) return rows;
  const i = birth ? birth.indexOf("-") : -1;
  const from = birth ? (i < 0 ? birth : birth.slice(0, i)) : "";
  const to = birth ? (i < 0 ? birth : birth.slice(i + 1)) : "";
  return rows.filter((r) => {
    if (sex && r.patientSex && r.patientSex !== sex) return false;
    const bd = r.patientBirthDate;
    if (bd) {
      if (from && bd < from) return false;
      if (to && bd > to) return false;
    }
    return true;
  });
}

/**
 * モダリティの複数選択を「どれかを含む」（OR）で C-FIND する。値ごとに 1 回ずつ問い、
 * StudyInstanceUID で重複を除いて合併する（先に見つかった行を残す）。上限を超える選択は黙って切らずに拒否する。
 */
export async function qrFindStudiesMerged<
  T extends { studyInstanceUid: string; patientSex?: string | null; patientBirthDate?: string | null },
>(
  f: StudyFilters | null,
  wildcard: "contains" | "prefix" | "exact" | undefined,
  find: (matchKeys: Record<string, string>) => Promise<T[]>,
): Promise<T[]> {
  const base = filtersToMatchKeys(f, wildcard);
  const mods = modalityValues(f);
  if (mods.length > MAX_QR_MODALITIES) {
    throw new Error(`modality-limit:${mods.length}:${MAX_QR_MODALITIES}`);
  }
  if (mods.length <= 1) return recheckPatientKeys(await find(base), f);
  const merged = new Map<string, T>();
  for (const mod of mods) {
    for (const row of await find({ ...base, ModalitiesInStudy: mod })) {
      if (!merged.has(row.studyInstanceUid)) merged.set(row.studyInstanceUid, row);
    }
  }
  return recheckPatientKeys([...merged.values()], f);
}

/** StudyFilters を C-FIND の matchKeys（DICOM キーワード）へ変換する。 */
export function filtersToMatchKeys(
  f: StudyFilters | null,
  /** 患者 ID・名前の一致方法（通信先ごとの設定）。既定は部分一致（前後に *）。 */
  wildcard: "contains" | "prefix" | "exact" = "contains",
): Record<string, string> {
  const wrap = (v: string) => (wildcard === "exact" ? v : wildcard === "prefix" ? `${v}*` : `*${v}*`);
  const m: Record<string, string> = {};
  if (!f) return m;
  if (f.patientId) m.PatientID = wrap(f.patientId);
  if (f.patientName) m.PatientName = wrap(f.patientName);
  if (f.accessionNumber) m.AccessionNumber = f.accessionNumber;
  if (f.patientSex) m.PatientSex = f.patientSex;
  if (f.patientBirthDate) m.PatientBirthDate = f.patientBirthDate;
  // モダリティは 1 回の C-FIND に 1 値だけ置く（複数は modalityValues で分け、qrFindStudiesMerged が値ごとに問う）。
  const mods = modalityValues(f);
  if (mods.length > 0) m.ModalitiesInStudy = mods[0];
  // StudyDate は範囲表記 "from-to" / "from-" / "-to" / 単日。
  const from = f.studyDateFrom;
  const to = f.studyDateTo;
  if (from || to) {
    m.StudyDate = from && from === to ? from : `${from ?? ""}-${to ?? ""}`;
  }
  return m;
}
