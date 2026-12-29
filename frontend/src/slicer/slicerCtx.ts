/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 開いたままの Slicer が、読み直さずに受け取る中心（MPR の「この中心で Slicer を開く」）。 */
import type { Vec3 } from "../viewer/reslice";

export function centerFromCtx(raw: string | null, seriesUid: string): Vec3 | null {
  if (!raw) return null;
  try {
    const ctx = JSON.parse(raw) as { series?: { seriesInstanceUid?: string }; center?: unknown };
    const c = ctx.center;
    return ctx.series?.seriesInstanceUid === seriesUid && Array.isArray(c) && c.length === 3 && c.every((v) => Number.isFinite(v))
      ? (c as Vec3)
      : null;
  } catch {
    return null;
  }
}
