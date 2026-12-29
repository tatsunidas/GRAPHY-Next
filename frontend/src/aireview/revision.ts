/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 記録に残す修正量（backend の aireview/RevisionMetrics と対応）。
import type { DiffReason, LabelDiff } from "./segDiff";

/** 差を出せなかった理由。`multiple`・`readError` は SEG を読めなかった場合。 */
export type RevisionReason = DiffReason | "multiple" | "readError";

export interface RevisionMetrics {
  /** ラベルごとの値。差を出せないときは空（0 を入れない）。 */
  labels: LabelDiff[];
  /** 差を出せなかった理由。出せたときは null。 */
  reason: RevisionReason | null;
}

export const diceText = (dice: number | null | undefined, notComputable: string) =>
  dice === null || dice === undefined ? notComputable : dice.toFixed(3);
