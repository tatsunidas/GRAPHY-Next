/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 「2 つの ROI の比較」の、画面によらない部分（A・B の既定、注意の文の鍵、CSV の行）。計算は `viewer/roiCompare`。 */
import { cell } from "../viewer/roiStatsCsv";
import type { RoiCompareInput, RoiCompareResult } from "../viewer/roiCompare";

export interface CompareChoice {
  uid: string;
  /** 一覧の番号（1 始まり）。 */
  index: number;
  label: string;
  value: RoiCompareInput | null;
}

/**
 * 対象 A・参照 B。手で選んだ値があればそれ、無ければ ROI マネージャで選んだ 2 件、それも無ければ値のある先頭の 2 件。
 * 比べられる ROI が 2 件に満たなければ null。
 */
export function pickComparePair(
  choices: readonly CompareChoice[],
  chosen: { a: string; b: string } | null,
  preselected: readonly string[],
): { a: CompareChoice; b: CompareChoice } | null {
  if (choices.length < 2) return null;
  const by = (uid: string | undefined) => choices.find((c) => c.uid === uid);
  const manual = chosen && by(chosen.a) && by(chosen.b) ? { a: by(chosen.a)!, b: by(chosen.b)! } : null;
  if (manual) return manual;
  const selected = choices.filter((c) => preselected.includes(c.uid));
  if (selected.length === 2) return { a: selected[0], b: selected[1] };
  const withValues = choices.filter((c) => c.value);
  const [a, b] = withValues.length >= 2 ? withValues : choices;
  return { a, b };
}

/** 値に添える注意（i18n の鍵）。 */
export function compareNoticeKeys(a: RoiCompareInput | null, b: RoiCompareInput | null, result: RoiCompareResult): string[] {
  const reasons = [result.ratio, result.difference, result.michelson, result.weber].map((m) => m.reason);
  if (reasons.includes("no-values")) return ["roiCompare.warn.noValues"];
  if (reasons.includes("unit-mismatch")) return ["roiCompare.warn.unitMismatch"];
  const out: string[] = [];
  if (reasons.includes("reference-zero")) out.push("roiCompare.warn.referenceZero");
  if ((a && a.mean < 0) || (b && b.mean < 0)) out.push("roiCompare.warn.negative");
  if (reasons.includes("negative-mean")) out.push("roiCompare.warn.negativeMichelson");
  if (reasons.includes("sum-zero")) out.push("roiCompare.warn.sumZero");
  return out;
}

/** 計測結果の CSV の後ろに足す、比較の表（空行で区切る）。 */
export function compareCsv(a: CompareChoice, b: CompareChoice, result: RoiCompareResult): string {
  const num = (v: number | null | undefined) => (typeof v === "number" && Number.isFinite(v) ? String(v) : "");
  const metrics = [result.ratio, result.difference, result.michelson, result.weber];
  const note = [...new Set(metrics.flatMap((m) => (m.reason ? [m.reason] : [])))].join(" ");
  const unit = a.value && b.value && a.value.unit === b.value.unit ? a.value.unit : "";
  return [
    ["compareA", "compareB", "meanA", "meanB", "valueUnit", "ratio", "difference", "michelson", "weber", "compareNote"],
    [a.label, b.label, num(a.value?.mean), num(b.value?.mean), unit, ...metrics.map((m) => num(m.value)), note],
  ].map((line) => line.map(cell).join(",")).join("\r\n");
}
