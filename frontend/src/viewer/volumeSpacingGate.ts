/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * ボリュームを組む前の判定（`volumeEligibility.ts`）を、画像・保存・ダイアログにつなぐ層。
 *
 * <p>組む入口（`buildMprVolume`・`buildDicomResliceVolume`・`loadRegVolume`）が呼ぶ。通れないときは
 * {@link VolumeRefusedError}（message は利用者に見せる理由）を投げる。
 */
import { imageLoader, metaData } from "@cornerstonejs/core";
import { fetchInstances } from "../api";
import { tOutsideReact } from "../i18n/i18n";
import { isVideoInstance } from "./seriesRenderable";
import { sliceGeometry, regularGrid } from "./sliceGeometry";
import { ASPECT_ONLY_KEY } from "./pixelAspect";
import { applyManualSpacing, purgeImages, fetchSavedSpacing, persistSpacing, seriesUidOfImageId } from "./manualSpacing";
import { promptPixelSpacing } from "./manualSpacingDialog";
import { recordManualSpacing } from "./manualSpacingUsage";
import {
  decideVolumeEligibility,
  planeHasPosition,
  planeSpacing,
  type PixelSpacingMm,
  type RefusalReason,
} from "./volumeEligibility";

export class VolumeRefusedError extends Error {
  constructor(readonly reason: RefusalReason, screen?: string) {
    super(tOutsideReact(`volumeSpacing.refuse.${reason}`, { screen: screen ?? tOutsideReact("volumeSpacing.screen.section") }));
    this.name = "VolumeRefusedError";
  }
}

/** 動画のシリーズは、聞かずに断る。`screen` は i18n のキー（画面の名前）。 */
export function refuseVideo(
  instances: ReadonlyArray<{ sopClassUid?: string | null; transferSyntaxUid?: string | null }>,
  screen: string,
): void {
  if (instances.some(isVideoInstance)) throw new VolumeRefusedError("video", tOutsideReact(screen));
}

export async function refuseVideoSeries(studyUid: string, seriesUid: string, screen: string): Promise<void> {
  // 一覧が取れないときは通す（読み込みの失敗は、この先の経路が理由を出す）。
  const instances = await fetchInstances(studyUid, seriesUid).catch(() => []);
  refuseVideo(instances, screen);
}

const planeOf = (id: string): Record<string, unknown> => (metaData.get("imagePlaneModule", id) ?? {}) as Record<string, unknown>;

/** 位置の情報から読んだスライス間隔（mm）。1 枚・重なりなどで決まらなければ null。 */
function sliceSpacingOf(imageIds: string[]): number | null {
  const g = sliceGeometry(
    imageIds.map((id) => {
      const p = planeOf(id);
      return { id, ipp: p.imagePositionPatient as ArrayLike<number>, iop: p.imageOrientationPatient as ArrayLike<number> };
    }),
  );
  if (g.kind === "duplicates" || g.positions.length < 2) return null;
  const v = g.kind === "uniform" ? Math.abs(g.nominalSpacing) : regularGrid(g).spacing;
  return Number.isFinite(v) && v > 0 ? v : null;
}

const loadAll = (ids: string[]) => Promise.all(ids.map((id) => imageLoader.loadAndCacheImage(id).catch(() => null)));

/**
 * 装置の校正（超音波の領域・XA の空間校正）。間隔が無いときだけ引くので、ローダのワーカーまで読む
 * モジュールは、その場で読み込む。
 */
async function deviceCalibrationOf(imageId: string): Promise<PixelSpacingMm | null> {
  try {
    const persistence = await import("./xaCalibrationPersistence");
    await persistence.ensureXaCalibrationsLoaded();
    const { calibrationForImageId } = await import("./xaCalibrationProvider");
    const c = calibrationForImageId(imageId);
    return c && c.source !== "dicom-pixel-spacing" && c.mmPerPxRow != null && c.mmPerPxCol != null
      ? { row: c.mmPerPxRow, col: c.mmPerPxCol }
      : null;
  } catch {
    return null;
  }
}

/** 保存した値、無ければ入力してもらった値。やめたら {@link VolumeRefusedError}。 */
async function savedOrAsked(seriesUid: string, imageIds: string[]): Promise<{ spacing: PixelSpacingMm; slice: number | null }> {
  const slice = sliceSpacingOf(imageIds);
  let spacing = await fetchSavedSpacing(seriesUid);
  if (!spacing) {
    const series = (metaData.get("generalSeriesModule", imageIds[0]) ?? {}) as { seriesDescription?: string };
    spacing = await promptPixelSpacing({ sliceSpacing: slice, seriesLabel: series.seriesDescription });
    if (!spacing) throw new VolumeRefusedError("cancelled");
    await persistSpacing(seriesUid, spacing);
  }
  recordManualSpacing({ seriesUid, spacing, sliceSpacing: slice });
  return { spacing, slice };
}

/**
 * 表示（Cornerstone）の経路の入口。画像を読み込んだあと、組む前に呼ぶ。手入力の値を使うシリーズは、
 * `imagePlaneModule` へ注入して画像を読み直す。戻ったときは、全部の画像に画素の間隔がある。
 */
export async function ensureVolumeSpacing(imageIds: string[], opts: { prompt?: boolean } = {}): Promise<void> {
  if (imageIds.length === 0) return;
  await loadAll(imageIds);
  // 読めなかった画像は判定に入れない（組む側が今までどおり扱う）。
  const readable = imageIds.filter((id) => Object.keys(planeOf(id)).length > 0);
  if (readable.length === 0) return;
  if (!readable.every((id) => planeHasPosition(planeOf(id)))) throw new VolumeRefusedError("noPosition");
  const bySeries = new Map<string, string[]>();
  for (const id of readable) {
    if (planeSpacing(planeOf(id), ASPECT_ONLY_KEY)) continue;
    const uid = seriesUidOfImageId(id);
    const list = bySeries.get(uid);
    if (list) list.push(id);
    else bySeries.set(uid, [id]);
  }
  for (const [seriesUid, ids] of bySeries) {
    const decision = decideVolumeEligibility({
      isVideo: false,
      hasPositions: true,
      deviceCalibration: await deviceCalibrationOf(ids[0]),
      pixelSpacing: null,
      saved: null,
    });
    // 2D の窓の中で組む経路（prompt: false）は、聞かず、2D の表示を変える注入もしない。
    if (opts.prompt === false && decision.kind !== "proceed") throw new VolumeRefusedError("noSpacing");
    // 装置の校正があれば聞かない（校正の provider が注入する。読み直せば画像に載る）。
    const spacing = decision.kind === "proceed" ? decision.spacing : (await savedOrAsked(seriesUid, ids)).spacing;
    if (decision.kind !== "proceed") applyManualSpacing(seriesUid, spacing, ids);
    else purgeImages(ids);
    await loadAll(ids);
  }
}

/**
 * 画素を自前で並べる経路（`loadRegVolume`）の入口。画像に間隔が無いときの値を返す。
 * 2D の表示は変えないので、`imagePlaneModule` へは注入しない。
 */
export async function resolveSeriesSpacing(seriesUid: string, imageIds: string[]): Promise<PixelSpacingMm> {
  const plane = planeOf(imageIds[0]);
  const decision = decideVolumeEligibility({
    isVideo: false,
    hasPositions: imageIds.every((id) => planeHasPosition(planeOf(id))),
    deviceCalibration: planeSpacing(plane, ASPECT_ONLY_KEY) ? null : await deviceCalibrationOf(imageIds[0]),
    pixelSpacing: planeSpacing(plane, ASPECT_ONLY_KEY),
    saved: null,
  });
  if (decision.kind === "refuse") throw new VolumeRefusedError(decision.reason);
  if (decision.kind === "proceed") return decision.spacing;
  return (await savedOrAsked(seriesUid, imageIds)).spacing;
}
