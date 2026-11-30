/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 「この患者の検査」を引く。
//
// 検査の検索（`GET /api/studies`）の患者 ID・氏名は部分一致なので、そのまま使うと別の患者が混ざる
// （P1 の検索に P10 も出る）。患者を 1 人に決める画面は、必ずここを通して、同じ患者の検査だけに絞る。
// 基準は backend の患者の削除・編集（`findByPatientId`）と同じで、大文字・小文字も区別する。
import { fetchStudies, type Study } from "./api";

/** 患者 ID が完全に同じ検査。ID が空の患者は、ID が空の検査すべて（DB 管理の患者の単位と同じ）。 */
export async function fetchStudiesOfPatient(patientId: string): Promise<Study[]> {
  // 空の患者 ID は検索条件から落ちて全検査が返るので、「未設定のみ」で取る
  const found = await fetchStudies(patientId ? { patientId } : { missingPatientInfo: true });
  return found.filter((s) => (s.patientId ?? "") === patientId);
}

/** 患者 ID が空で、氏名が完全に同じ検査（ID が空の別人を混ぜない）。 */
export async function fetchStudiesOfNameWithoutId(patientName: string): Promise<Study[]> {
  const found = await fetchStudies({ patientName });
  return found.filter((s) => !s.patientId && s.patientName === patientName);
}
