/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { createReport, updateReport, type CreateReportRequest, type ReportDetail, type ReportType } from "../api";
import { fetchOperator } from "../operator/operator";
import { log } from "../log";
import { fetchSettings } from "../settings/settingsApi";

const REPORT_TYPES: ReportType[] = ["GENERAL", "IMAGING_DIAGNOSTIC", "TECHNOLOGIST", "MEASUREMENT"];

/** 環境設定「レポート」＞「デフォルトの種別」を読む。未設定/不正値は GENERAL。 */
export async function resolveDefaultReportType(): Promise<ReportType> {
  try {
    const m = await fetchSettings();
    const v = m["report.defaultType"];
    return (REPORT_TYPES as string[]).includes(v ?? "") ? (v as ReportType) : "GENERAL";
  } catch {
    return "GENERAL";
  }
}

/**
 * レポートを新しく作り、この PC の利用者を編集者の 1 行目（著者）に入れる。利用者は画面で直せる・消せる。
 * 名前か役割が未設定なら何も足さない（役割は必須の欄で、本体が勝手に決めない）。
 * 利用者を足せなくても、作ったレポートは返す。
 */
export async function createReportWithAuthor(req: CreateReportRequest): Promise<ReportDetail> {
  const created = await createReport(req);
  try {
    const op = await fetchOperator();
    if (!op.name || !op.role) return created;
    return await updateReport(created.id, {
      participants: [
        { name: op.name, staffRole: op.role, participationType: "AUTHOR", organization: op.affiliation },
      ],
    });
  } catch (e) {
    log.warn("could not add the operator to the new report", e);
    return created;
  }
}
