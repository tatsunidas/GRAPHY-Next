/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 位置のずれの向きと量の文（SEG の取り込みと radiomics の注記で同じ言い方にする）。 */
type T = (key: string, params?: Record<string, string | number>) => string;

/**
 * 例:「右へ 12 画素（8.4 mm）・下へ 3 画素（2.1 mm）」。mm は分かるときだけ。
 *
 * @param digits 画素の小数の桁（整数個でないずれを出すときは 2）
 */
export function shiftText(t: T, s: { right: number; down: number; rightMm?: number; downMm?: number }, digits = 0): string {
  const part = (v: number, mm: number | undefined, plus: string, minus: string) => {
    if (Math.abs(v) < 0.5 * 10 ** -digits) return null;
    const head = t(`roiMgr.shift.${v > 0 ? plus : minus}`, { n: Math.abs(v).toFixed(digits) });
    return mm === undefined ? head : head + t("roiMgr.shift.mm", { mm: Number(Math.abs(mm).toFixed(3)) });
  };
  return [part(s.right, s.rightMm, "right", "left"), part(s.down, s.downMm, "down", "up")]
    .filter(Boolean)
    .join(t("roiMgr.shift.join"));
}
