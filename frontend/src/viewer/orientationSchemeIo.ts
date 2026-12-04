/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 方位ラベルの表記を決めるための読み取り（DICOM のタグ・全体設定）。純関数は `orientationScheme.ts`。 */
import { fetchSettings } from "../settings/settingsApi";
import { readDicomString } from "./dicomText";
import { dataSetOf } from "./overlayText";
import { parseSchemeSetting, resolveScheme, type OrientationScheme, type OrientationSchemeSetting } from "./orientationScheme";

/** imageId（wadouri）のデータセットから AnatomicalOrientationType を読む。読めなければ null。 */
export function readAnatomicalOrientationType(imageId: string | null | undefined): string | null {
  if (!imageId) return null;
  const ds = dataSetOf(imageId);
  if (!ds) return null;
  try {
    const v = readDicomString(ds, "00102210");
    return v && v.trim() ? v.trim() : null;
  } catch {
    return null;
  }
}

/** 全体設定とタグから表記を決める（MPR・3D 用。2D は SeriesViewer が同じ部品で決める）。設定が読めなければ auto。 */
export async function resolveSchemeFor(firstImageId: string | null | undefined): Promise<OrientationScheme> {
  let setting: OrientationSchemeSetting = "auto";
  try {
    const m = await fetchSettings();
    setting = parseSchemeSetting(m["viewer.anatomicalOrientation"]);
  } catch {
    /* 既定のまま */
  }
  return resolveScheme(setting, readAnatomicalOrientationType(firstImageId));
}
