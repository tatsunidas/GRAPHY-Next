/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 一括操作の確認と結果の組み立て（純関数）。
import type { BulkItem, BulkJobStatus } from "./bulkApi";

/** 利用者の選択によらず、削除・移動から除く理由（backend と同じ）。 */
export const FORCED_REASONS = ["lock", "inUse", "busy"];

export interface BulkPlan {
  /** 処理する検査。 */
  targets: BulkItem[];
  /** ロック中・開いているので必ず除く検査。 */
  forced: BulkItem[];
  /** 利用者が選んだ理由で除く検査。 */
  excluded: BulkItem[];
  images: number;
  bytes: number;
}

export function planOf(items: readonly BulkItem[], excludeReasons: ReadonlySet<string>): BulkPlan {
  const targets: BulkItem[] = [];
  const forced: BulkItem[] = [];
  const excluded: BulkItem[] = [];
  for (const it of items) {
    if (it.reasons.some((r) => FORCED_REASONS.includes(r))) forced.push(it);
    else if (it.reasons.some((r) => excludeReasons.has(r))) excluded.push(it);
    else targets.push(it);
  }
  return {
    targets,
    forced,
    excluded,
    images: targets.reduce((n, i) => n + i.instances, 0),
    bytes: targets.reduce((n, i) => n + i.sizeBytes, 0),
  };
}

/** 記録の内訳: 理由ごとの検査の数（必ず除く検査は数えない）。 */
export function recordReasonCounts(items: readonly BulkItem[]): { reason: string; n: number }[] {
  const counts = new Map<string, number>();
  for (const it of items) {
    if (it.reasons.some((r) => FORCED_REASONS.includes(r))) continue;
    for (const r of it.reasons) counts.set(r, (counts.get(r) ?? 0) + 1);
  }
  return [...counts].map(([reason, n]) => ({ reason, n })).sort((a, b) => a.reason.localeCompare(b.reason));
}

/** 一覧の中身が変わった検査（削除・移動できた、または一部が消えた）。 */
export function changedStudyUids(plan: BulkPlan, s: BulkJobStatus): string[] {
  // 失敗で終わったときも含める（途中まで消えていることがある。知らせすぎても一覧を読み直すだけ）
  if (s.operation === "copy") return [];
  const untouched = new Set([...s.skipped, ...s.copiedOnly].map((o) => o.studyUid));
  return plan.targets.map((i) => i.studyUid).filter((u) => !untouched.has(u));
}
