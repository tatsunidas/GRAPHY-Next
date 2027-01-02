/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** マスクの位置をそろえ直して計算したときの注記。そろえていなければ何も出さない。 */
import type { CSSProperties } from "react";
import type { MaskShift } from "../api";
import { useI18n } from "../i18n/i18n";
import { shiftText } from "../viewer/shiftText";

type T = ReturnType<typeof useI18n>["t"];

export function maskShiftMessage(t: T, shifts: ReadonlyArray<MaskShift> | null | undefined): string | null {
  if (!shifts?.length) return null;
  return t("roiMgr.shift.analysisNote", { amount: shifts.map((s) => shiftText(t, s)).join(" / ") });
}

export function MaskShiftNote({ shifts, style, testId }: { shifts?: ReadonlyArray<MaskShift> | null; style?: CSSProperties; testId: string }) {
  const { t } = useI18n();
  const message = maskShiftMessage(t, shifts);
  return message ? <div style={style} data-testid={testId}>⚠ {message}</div> : null;
}
