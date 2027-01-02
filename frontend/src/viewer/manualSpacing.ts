/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 手入力の画素の間隔の読み書きと、Cornerstone の `imagePlaneModule` への注入。
 *
 * <p>注入は、ボリュームを作る窓が {@link applyManualSpacing} したシリーズの、**間隔の無い画像だけ**に効く。
 * 2D ビューアの表示は変えない（位置合わせは値を直に使い、ここへは登録しない）。
 */
import { cache, Enums, metaData } from "@cornerstonejs/core";
import { fetchSettings, saveSettings } from "../settings/settingsApi";
import { ASPECT_ONLY_KEY } from "./pixelAspect";
import { MANUAL_SPACING_PREFIX, savedSpacingFrom, serializeSpacing } from "./manualSpacingStorage";
import { planeSpacing, type PixelSpacingMm } from "./volumeEligibility";

export async function fetchSavedSpacing(seriesUid: string): Promise<PixelSpacingMm | null> {
  // 設定が読めないときは「保存が無い」として聞く（1 mm は当てない）。
  const map = await fetchSettings().catch(() => ({}) as Record<string, string>);
  const saved = savedSpacingFrom(map, seriesUid);
  if (saved) known.set(seriesUid, saved);
  return saved;
}

export async function persistSpacing(seriesUid: string, spacing: PixelSpacingMm): Promise<void> {
  const value = serializeSpacing(spacing, new Date().toISOString());
  if (seriesUid) await saveSettings({ [MANUAL_SPACING_PREFIX + seriesUid]: value });
  known.set(seriesUid, spacing);
}

/** この窓で読んだ・入力した値（同期で引く用）。 */
const known = new Map<string, PixelSpacingMm>();
export const knownSpacing = (seriesUid: string): PixelSpacingMm | null => known.get(seriesUid) ?? null;

/** imagePlaneModule へ注入する値（シリーズ UID → 値）。 */
const applied = new Map<string, PixelSpacingMm>();

export function seriesUidOfImageId(imageId: string): string {
  const m = metaData.get("generalSeriesModule", imageId) as { seriesInstanceUID?: string } | undefined;
  return m?.seriesInstanceUID ?? "";
}

/**
 * 値を注入し、間隔の無いまま作られた画像を捨てる（次の読み込みで、この値を持つ画像になる）。
 */
export function applyManualSpacing(seriesUid: string, spacing: PixelSpacingMm, imageIds: string[]): void {
  registerManualSpacingProvider();
  applied.set(seriesUid, spacing);
  purgeImages(imageIds);
}

/** 間隔の無いまま作られた画像を捨てる。 */
export function purgeImages(imageIds: string[]): void {
  for (const id of imageIds) {
    try {
      if (cache.getImageLoadObject(id)) cache.removeImageLoadObject(id, { force: true });
    } catch {
      /* 載っていない */
    }
  }
}

/** テスト用。 */
export function clearManualSpacing(): void {
  applied.clear();
  known.clear();
}

let registered = false;
let reentrant = false;

/** 冪等。XA の校正の provider（12000）より上に置き、その結果に間隔が無いときだけ足す。 */
export function registerManualSpacingProvider(): void {
  if (registered) return;
  registered = true;
  metaData.addProvider((type: string, ...query: unknown[]): unknown => {
    if (type !== "imagePlaneModule" && type !== "calibratedPixelSpacing") return undefined;
    const imageId = query[0];
    if (reentrant || applied.size === 0 || typeof imageId !== "string") return undefined;
    const spacing = applied.get(seriesUidOfImageId(imageId));
    if (!spacing) return undefined;
    reentrant = true;
    let base: Record<string, unknown> | undefined;
    try {
      base = metaData.get("imagePlaneModule", imageId) as Record<string, unknown> | undefined;
    } finally {
      reentrant = false;
    }
    if (!base || planeSpacing(base, ASPECT_ONLY_KEY)) return undefined;
    if (type === "calibratedPixelSpacing") return { type: Enums.CalibrationTypes.USER, scale: 1 };
    const out: Record<string, unknown> = {
      ...base,
      rowPixelSpacing: spacing.row,
      columnPixelSpacing: spacing.col,
      pixelSpacing: [spacing.row, spacing.col],
    };
    delete out[ASPECT_ONLY_KEY];
    return out;
  }, 13000);
}
