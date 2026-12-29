/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// AI 結果の確認の窓の判定（純関数）。
import type { Study, TagDumpRow } from "../api";
import { cell } from "../viewer/roiStatsCsv";
import type { AiResult, Algorithm, LedgerModel, ModelStatus } from "./api";
import { diceText } from "./revision";
import type { LabelDiff } from "./segDiff";

export const resultKey = (r: { seriesInstanceUid: string; sopInstanceUid: string | null }) =>
  `${r.seriesInstanceUid}/${r.sopInstanceUid ?? ""}`;

export type StatusFilter = "ALL" | AiResult["status"];

export const filterResults = (results: AiResult[], filter: StatusFilter) =>
  filter === "ALL" ? results : results.filter((r) => r.status === filter);

/** 台帳に無ければ null（「登録なし」）。 */
export function ledgerStatus(a: Algorithm, models: ReadonlyArray<LedgerModel>): ModelStatus | null {
  const hits = models.filter((m) => m.name === a.name && m.version === a.version);
  if (hits.length === 0) return null;
  const statuses = hits.map((m) => {
    // 来歴の重みが台帳の申告と違えば、確認した重みではない
    const otherWeights = a.weightsSha256 && a.weightsSha256.toLowerCase() !== (m.weightsSha256 ?? "");
    return m.status === "CONFIRMED" && otherWeights ? "UNCONFIRMED" : m.status;
  });
  // 同じ名前・版を複数のプラグインが申告していて判断が割れるときは、良い方を採らない
  if (statuses.includes("NONCOMMERCIAL")) return "NONCOMMERCIAL";
  return statuses.every((s) => s === "CONFIRMED") ? "CONFIRMED" : "UNCONFIRMED";
}

export const modelLabel = (a: Algorithm) => [a.name ?? "?", a.version].filter(Boolean).join(" ");

/** SEG・GSPS の属性ダンプから、元のシリーズの UID（ReferencedSeriesSequence の中の SeriesInstanceUID）。 */
export function referencedSeriesUids(rows: ReadonlyArray<TagDumpRow>): string[] {
  const norm = (t: string) => t.replace(/[(),\s]/g, "").toUpperCase();
  const out: string[] = [];
  let depth: number | null = null;
  for (const r of rows) {
    if (depth !== null && r.depth <= depth) depth = null;
    if (norm(r.tag) === "00081115") depth = r.depth;
    else if (depth !== null && norm(r.tag) === "0020000E" && r.value) out.push(r.value.trim());
  }
  return [...new Set(out)];
}

export interface CsvLabels {
  header: string[];
  status: (s: AiResult["status"]) => string;
  kind: (k: AiResult["kind"]) => string;
  license: (s: ModelStatus | null) => string;
  notComputable: string;
  /** 修正量が何との差か（直して採用した版／保存までに直した量）。 */
  basis: (b: "review" | "save") => string;
}

/** 修正量の列: AI の体積・直した版・追加・削除（mL）、Dice、何との差か。記録が無ければ空（0 を入れない）。 */
function revisionCells(r: AiResult, labels: CsvLabels): string[] {
  const reviewed = r.status === "UNREVIEWED" ? null : r.latest?.revision;
  const m = reviewed ?? r.savedRevision?.revision;
  if (!m) return ["", "", "", "", "", ""];
  const basis = labels.basis(reviewed ? "review" : "save");
  if (m.reason || !m.labels.length) return ["", "", "", "", labels.notComputable, basis];
  const each = (value: (l: LabelDiff) => string) =>
    m.labels.map((l) => (m.labels.length > 1 ? `${l.label}: ${value(l)}` : value(l))).join("; ");
  return [
    ...(["beforeMl", "afterMl", "addedMl", "removedMl"] as const).map((k) => text(each((l) => l[k].toFixed(3)))),
    text(each((l) => diceText(l.dice, labels.notComputable))),
    basis,
  ];
}

/** 表計算ソフトが式として読まないようにする（コメントや説明は利用者・プラグインの自由記述）。 */
const text = (v: string | null | undefined) => (v && /^[=+\-@\t\r]/.test(v) ? `'${v}` : v ?? "");

export function resultsToCsv(
  results: ReadonlyArray<AiResult>,
  studies: ReadonlyMap<string, Study>,
  models: ReadonlyArray<LedgerModel>,
  labels: CsvLabels,
): string {
  const lines = [labels.header.map(cell).join(",")];
  for (const r of results) {
    const s = studies.get(r.studyInstanceUid);
    // 取り消しで未確認に戻った行に、決めた人を出さない（経緯は履歴にある）
    const decided = r.status === "UNREVIEWED" ? null : r.latest;
    lines.push(
      [
        labels.status(r.status),
        labels.kind(r.kind),
        text(r.seriesDescription),
        text(s?.patientId),
        s?.studyDate ?? "",
        text(r.algorithms.map((a) => a.name ?? "").join("; ")),
        text(r.algorithms.map((a) => a.version ?? "").join("; ")),
        r.algorithms.map((a) => labels.license(ledgerStatus(a, models))).join("; "),
        text(decided?.operatorName),
        decided?.recordedAt ?? "",
        text(decided?.comment),
        ...revisionCells(r, labels),
        r.studyInstanceUid,
        r.seriesInstanceUid,
        r.sopInstanceUid ?? "",
      ]
        .map(cell)
        .join(","),
    );
  }
  return lines.join("\r\n") + "\r\n";
}
