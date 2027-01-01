/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 仮想内視鏡ウィンドウのボリューム読み込み。MPR・3D ビューアと同じ経路
 * （レイアウトのセル → メモリの確認 → `buildMprVolume`〔チルト補正込み〕）で、断面と内視鏡が同じ volumeId を使う。
 */
import { metaData } from "@cornerstonejs/core";
import { fetchInstances, fetchSeries, fetchSeriesLayout, prefetchSeries, type Series } from "../api";
import { ensureCornerstoneInitialized } from "../viewer/cornerstoneSetup";
import { SliceDuplicatesError, sopGridIndexMap } from "../viewer/depthVolume";
import { transposeDirection, type VolumeGeom } from "../viewer/labelVolume";
import { imageIdForInstance, imageIdsForLayoutStack, frameNumberOfImageId, sopFromImageId } from "../viewer/imageId";
import { buildMprVolume } from "../viewer/mpr";
import { panelToneOf, type SeriesTone } from "../viewer/seriesTone";
import type { OrientationScheme } from "../viewer/orientationScheme";
import { resolveSchemeFor } from "../viewer/orientationSchemeIo";
import type { ResliceVolume } from "../viewer/reslice";
import { resliceVolumeFromCache, volumeDefaultVoi } from "../viewer/slicer";
import { getAppliedVolumeMaxMb, isCacheSizeExceeded } from "../viewer/volumeMemory";
import { confirmVolumeMemory } from "../viewer/volumeMemoryGuard";
import { MIN_SLAB_MM, finestVoxelMm, tooFineForVolumeRendering } from "../viewer/volumeScale";
import type { VirtualEndoCtx } from "./virtualEndoCtx";
import { refuseVideoSeries, VolumeRefusedError } from "../viewer/volumeSpacingGate";

type T = (key: string, vars?: Record<string, string | number>) => string;

export interface LoadedVolume {
  volumeId: string;
  vol: ResliceVolume;
  series: Series;
  title: string;
  scheme: OrientationScheme;
  /** 既定の W/L（データに無ければ値の範囲から）。 */
  wl: { center: number; width: number };
  /** 断面の階調（SIGMOID・VOI LUT）。線形は null。 */
  tone?: SeriesTone | null;
  /** チルト補正した角度（度）。補正なしは null。 */
  tiltDeg: number | null;
  studyUid: string;
  c: number;
  t: number;
  /** 座標系（経路の保存・読み込みの照合に使う）。分からなければ null。 */
  frameOfReferenceUid: string | null;
  /** マスクを載せるときの格子（体積と同じ）。 */
  geom: VolumeGeom;
  /** 画像の SOP → 体積のスライス番号（マスクを、描かれている画像と同じスライスに載せる）。 */
  sopToK?: Map<string, number>;
}

/** 断面用の体積（`ResliceVolume`）と同じ格子を、マスク用の形で。 */
export const geomOf = (vol: ResliceVolume): VolumeGeom => ({
  dims: [vol.dimensions[0], vol.dimensions[1], vol.dimensions[2]],
  spacing: [vol.spacing[0], vol.spacing[1], vol.spacing[2]],
  origin: [vol.origin[0], vol.origin[1], vol.origin[2]],
  direction: transposeDirection(vol.direction),
});

export type LoadResult = { ok: true; value: LoadedVolume } | { ok: false; message: string };

/** 値の範囲（間引いて走査）。 */
export function dataRange(data: ArrayLike<number>): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  const stride = Math.max(1, Math.floor(data.length / 2_000_000));
  for (let i = 0; i < data.length; i += stride) {
    const v = data[i];
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return Number.isFinite(lo) && hi > lo ? [lo, hi] : [0, 1];
}

export async function loadVirtualEndoVolume(ctx: VirtualEndoCtx, mode: "standalone" | "web", t: T): Promise<LoadResult> {
  const fail = (message: string): LoadResult => ({ ok: false, message });
  try {
    await ensureCornerstoneInitialized();
    let series = ctx.series;
    if (!series) {
      const list = await fetchSeries(ctx.study.studyInstanceUid);
      series = list.slice().sort((a, b) => b.numberOfInstances - a.numberOfInstances)[0];
    }
    if (!series) return fail(t("mpr.noSeries"));
    const studyUid = ctx.study.studyInstanceUid;
    const seriesUid = series.seriesInstanceUid;
    await refuseVideoSeries(studyUid, seriesUid, "volumeSpacing.screen.virtualEndo");
    const layout = await fetchSeriesLayout(studyUid, seriesUid).catch(() => null);
    if (tooFineForVolumeRendering(layout)) {
      return fail(t("volume.tooFine", { voxel: String(finestVoxelMm(layout)?.toPrecision(3)), min: String(MIN_SLAB_MM) }));
    }
    const c0 = Math.min(Math.max(0, ctx.c ?? 0), (layout?.nC ?? 1) - 1);
    const t0 = Math.min(Math.max(0, ctx.t ?? 0), (layout?.nT ?? 1) - 1);
    let imageIds = layout ? imageIdsForLayoutStack(layout.cells, mode, c0, t0, studyUid, seriesUid) : [];
    if (imageIds.length < 3 && (!layout || (layout.nC <= 1 && layout.nT <= 1))) {
      const instances = await fetchInstances(studyUid, seriesUid);
      imageIds = instances.map((i) => imageIdForInstance(mode, i.sopInstanceUid, studyUid, seriesUid));
    }
    if (imageIds.length < 3) return fail(t("mpr.needVolume"));
    const mem = await confirmVolumeMemory({ layout, sliceCount: imageIds.length, modality: series.modality, target: "viewer3d", t18n: t });
    if (!mem.proceed) return fail(t("common.volumeMemCanceled"));
    if (mode === "web") {
      try {
        await prefetchSeries(studyUid, seriesUid);
      } catch {
        /* 先読みは最適化。失敗しても個別に取得して続ける */
      }
    }
    const volumeId = `graphy-virtualendo-vol:${seriesUid}`;
    const built = await buildMprVolume(imageIds, series.modality, volumeId, { maxBytes: mem.enforceMaxBytes });
    const vol = resliceVolumeFromCache(volumeId);
    if (!vol) return fail(t("mpr.error"));
    const scheme = await resolveSchemeFor(built.sortedImageIds?.[0] ?? imageIds[0]);
    const [lo, hi] = dataRange(vol.data);
    const sorted = built.sortedImageIds ?? null;
    const panelTone = await panelToneOf(sorted ?? imageIds);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const meta = (type: string, id: string) => (metaData.get(type, id) ?? {}) as any;
    const forUid = meta("imagePlaneModule", sorted?.[0] ?? imageIds[0]).frameOfReferenceUID;
    return {
      ok: true,
      value: {
        volumeId,
        vol,
        series,
        title: series.seriesDescription || seriesUid,
        scheme,
        wl: panelTone?.window ?? volumeDefaultVoi(volumeId) ?? { center: (lo + hi) / 2, width: hi - lo },
        tone: panelTone?.tone ?? null,
        tiltDeg: built.corrected ? (built.tiltAngleDeg ?? null) : null,
        studyUid,
        c: c0,
        t: t0,
        frameOfReferenceUid: typeof forUid === "string" && forUid ? forUid : null,
        geom: geomOf(vol),
        // 切り出したフレームは画像内の SOP が別の値になるので、URL の SOP（元のファイル）を先に使う
        sopToK: sorted
          ? sopGridIndexMap(sorted.map((id) => sopFromImageId(id) ?? (meta("sopCommonModule", id).sopInstanceUID as string | undefined)), built.grid?.gridIndexOf, sorted.map(frameNumberOfImageId))
          : undefined,
      },
    };
  } catch (e) {
    return fail(
      e instanceof VolumeRefusedError
        ? e.message
        : isCacheSizeExceeded(e)
        ? t("common.volumeMemExceeded", { budgetMb: String(getAppliedVolumeMaxMb()) })
        : e instanceof SliceDuplicatesError
          ? t("volumeDepth.duplicates")
          : `${t("mpr.error")}: ${String(e)}`,
    );
  }
}
