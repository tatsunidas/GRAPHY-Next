/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 仮想内視鏡ウィンドウのボリューム読み込み。MPR・3D ビューアと同じ経路
 * （レイアウトのセル → メモリの確認 → `buildMprVolume`〔チルト補正込み〕）で、断面と内視鏡が同じ volumeId を使う。
 */
import { fetchInstances, fetchSeries, fetchSeriesLayout, prefetchSeries, type Series } from "../api";
import { ensureCornerstoneInitialized } from "../viewer/cornerstoneSetup";
import { SliceDuplicatesError } from "../viewer/depthVolume";
import { imageIdForInstance, imageIdsForLayoutStack } from "../viewer/imageId";
import { buildMprVolume } from "../viewer/mpr";
import type { OrientationScheme } from "../viewer/orientationScheme";
import { resolveSchemeFor } from "../viewer/orientationSchemeIo";
import type { ResliceVolume } from "../viewer/reslice";
import { resliceVolumeFromCache, volumeDefaultVoi } from "../viewer/slicer";
import { getAppliedVolumeMaxMb, isCacheSizeExceeded } from "../viewer/volumeMemory";
import { confirmVolumeMemory } from "../viewer/volumeMemoryGuard";
import { MIN_SLAB_MM, finestVoxelMm, tooFineForVolumeRendering } from "../viewer/volumeScale";
import type { VirtualEndoCtx } from "./virtualEndoCtx";

type T = (key: string, vars?: Record<string, string | number>) => string;

export interface LoadedVolume {
  volumeId: string;
  vol: ResliceVolume;
  series: Series;
  title: string;
  scheme: OrientationScheme;
  /** 既定の W/L（データに無ければ値の範囲から）。 */
  wl: { center: number; width: number };
  /** チルト補正した角度（度）。補正なしは null。 */
  tiltDeg: number | null;
}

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
    return {
      ok: true,
      value: {
        volumeId,
        vol,
        series,
        title: series.seriesDescription || seriesUid,
        scheme,
        wl: volumeDefaultVoi(volumeId) ?? { center: (lo + hi) / 2, width: hi - lo },
        tiltDeg: built.corrected ? (built.tiltAngleDeg ?? null) : null,
      },
    };
  } catch (e) {
    return fail(
      isCacheSizeExceeded(e)
        ? t("common.volumeMemExceeded", { budgetMb: String(getAppliedVolumeMaxMb()) })
        : e instanceof SliceDuplicatesError
          ? t("volumeDepth.duplicates")
          : `${t("mpr.error")}: ${String(e)}`,
    );
  }
}
