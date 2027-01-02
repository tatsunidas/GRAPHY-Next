/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 手入力の画素の間隔を設定ストアへ置くときの**形**（純ロジック）。キーは `spacing.manual.<SeriesInstanceUID>`。
 *
 * <p>症例に紐づくデータなので、backend の `SettingsService.MANUAL_SPACING_PREFIX`（DB に置く・automator の
 * reset で消す）と同じ文字列にする。
 */
import { validSpacing, type PixelSpacingMm } from "./volumeEligibility";

export const MANUAL_SPACING_PREFIX = "spacing.manual.";

/** 壊れた値・別の版は使わない（長さの意味を変える値なので、疑わしいときは聞き直す）。 */
export function parseStoredSpacing(raw: string | null | undefined): PixelSpacingMm | null {
  if (!raw) return null;
  try {
    const o = JSON.parse(raw) as { v?: unknown; row?: unknown; col?: unknown };
    if (!o || o.v !== 1 || typeof o.row !== "number" || typeof o.col !== "number") return null;
    return validSpacing({ row: o.row, col: o.col });
  } catch {
    return null;
  }
}

export function serializeSpacing(s: PixelSpacingMm, savedAt: string): string {
  if (!validSpacing(s)) throw new Error("invalid pixel spacing");
  return JSON.stringify({ v: 1, row: s.row, col: s.col, savedAt });
}

export function savedSpacingFrom(settings: Record<string, string>, seriesUid: string): PixelSpacingMm | null {
  return seriesUid ? parseStoredSpacing(settings[MANUAL_SPACING_PREFIX + seriesUid]) : null;
}
