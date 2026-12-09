/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** ROI マネージャで選んだ行 → 画素置換の入力。画面の窓と外部からの操作で共用する。 */
import type { ReplaceRoi } from "../viewer/maskReplaceSource";
import type { PaintedRoiRow, RoiRow } from "../viewer/roiRows";

/** 塗りの ROI の統計・演算が対象にする segment。segment が 1 つだけなら行＝マスク全体（従来どおり非ゼロすべて）。 */
export function segFilterOf(r: Pick<PaintedRoiRow, "single" | "segIndex">): number | undefined {
  return r.single ? undefined : r.segIndex;
}

export interface ReplaceTargets {
  rois: ReplaceRoi[];
  /** 1 件以上あり、すべて塗りか面の図形。 */
  canReplace: boolean;
}

export function replaceTargets(rows: ReadonlyArray<RoiRow>, labelOf: (uid: string) => string | undefined): ReplaceTargets {
  const rois = rows.map((r): ReplaceRoi => {
    if (r.rowKind === "painted") return { operand: { kind: "painted", maskId: r.maskId, segIndex: segFilterOf(r) }, name: r.name };
    const shape = r as { uid: string; tool: string };
    return { operand: { kind: "shape", uid: shape.uid }, name: labelOf(shape.uid) || shape.tool };
  });
  const canReplace = rows.length > 0 && rows.every((r) => r.rowKind === "painted" || (r.rowKind === "shape" && r.kind === "area"));
  return { rois, canReplace };
}
