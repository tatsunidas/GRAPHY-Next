/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { partitionByLock } from "./roiLock";
import type { MeasureRow, PaintedRoiRow, RoiRow, RowOwner, SphereRoiRow } from "./roiRows";

/**
 * ROI マネージャの一括削除の振り分け（副作用なし）。
 * 形の ROI・計測・塗り ROI はロック中を残し、球はロックの対象外なので常に消す（グループ削除と同じ）。
 */
export interface DeletePlan {
  /** 消してよい注釈（形の ROI・計測）の uid。 */
  annUids: string[];
  painted: PaintedRoiRow[];
  spheres: SphereRoiRow[];
  /** ロック中で残す数。 */
  keptLocked: number;
  /** 実際に消す件数。 */
  total: number;
}

export function planDelete(
  rois: readonly RoiRow[],
  measures: readonly MeasureRow[],
  isLocked: (uid: string) => boolean,
  isPaintedLocked: (row: PaintedRoiRow) => boolean = () => false,
): DeletePlan {
  const uids = [
    ...rois.flatMap((r) => (r.rowKind === "shape" ? [r.uid] : [])),
    ...measures.map((m) => m.uid),
  ];
  const { removable, kept } = partitionByLock([...new Set(uids)], isLocked);
  const allPainted = rois.filter((r): r is PaintedRoiRow => r.rowKind === "painted");
  const painted = allPainted.filter((r) => !isPaintedLocked(r));
  const spheres = rois.filter((r): r is SphereRoiRow => r.rowKind === "sphere");
  return { annUids: removable, painted, spheres, keptLocked: kept.length + allPainted.length - painted.length, total: removable.length + painted.length + spheres.length };
}

const norm = (s: string) => s.trim();

/**
 * 基準の行と同じ名前の行（基準自身を含む）。同じ患者・同じシリーズに限り、前後の空白を除いた完全一致
 * （大文字小文字は区別する）。患者・シリーズが分からない行は、別の行と同じ持ち主とみなさない（基準 1 件だけ）。
 */
export function sameNameRows<T extends RowOwner & { key: string }>(
  rows: readonly T[],
  target: T,
  nameOf: (r: T) => string,
): T[] {
  if (!target.patientKey || !target.seriesUid) return [target];
  const name = norm(nameOf(target));
  return rows.filter(
    (r) => r.key === target.key || (r.patientKey === target.patientKey && r.seriesUid === target.seriesUid && norm(nameOf(r)) === name),
  );
}
