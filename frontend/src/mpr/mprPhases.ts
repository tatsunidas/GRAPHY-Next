/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** MPR の時相の切替: 時相ごとのボリュームを用意して、{@link PhaseDirector} に描画とキャッシュの操作を渡す。 */
import { cache } from "@cornerstonejs/core";

import { fetchSeriesLayout, prefetchSeries } from "../api";
import { buildMprVolume } from "../viewer/mpr";
import { imageIdsForLayoutStack } from "../viewer/imageId";
import type { VolumeGeom } from "../viewer/labelVolume";
import { PhaseDirector } from "../viewer/phaseDirector";
import { phaseHoldPlan, phaseVolumeId, type PhaseSource } from "../viewer/phaseVolumes";

/** キャッシュのボリュームの格子（画素は読まない）。 */
export function volumeGeomOf(volumeId: string): VolumeGeom | null {
  const v = cache.getVolume(volumeId) as unknown as
    | { dimensions?: number[]; spacing?: number[]; origin?: number[]; direction?: ArrayLike<number> }
    | undefined;
  if (!v?.dimensions || !v.spacing || !v.origin || !v.direction) return null;
  return {
    dims: [v.dimensions[0], v.dimensions[1], v.dimensions[2]],
    spacing: [v.spacing[0], v.spacing[1], v.spacing[2]],
    origin: [v.origin[0], v.origin[1], v.origin[2]],
    direction: Array.from(v.direction),
  };
}

export interface MprPhaseDeps {
  sources: PhaseSource[];
  startIndex: number;
  startVolumeId: string;
  mode: "standalone" | "web";
  modality: string | null;
  maxBytes?: number;
  budgetBytes: number;
  /** 3 面のボリュームを差し替え、画面の参照（ROI の時相・見出しなど）を合わせる。 */
  show(index: number, volumeId: string): Promise<void>;
  /** いま表示しているボリューム ID。 */
  currentVolumeId(): string;
}

export function createMprPhaseDirector(d: MprPhaseDeps): PhaseDirector {
  const idOf = (i: number) => (i === d.startIndex ? d.startVolumeId : phaseVolumeId(d.startVolumeId, d.sources[i]));
  const inflight = new Map<number, Promise<string>>();
  const build = async (i: number): Promise<string> => {
    const vid = idOf(i);
    if (cache.getVolume(vid)) return vid;
    const src = d.sources[i];
    const layout = await fetchSeriesLayout(src.studyUid, src.seriesUid);
    const c = Math.min(Math.max(0, src.c), Math.max(0, layout.nC - 1));
    const t = Math.min(Math.max(0, src.t), Math.max(0, layout.nT - 1));
    const ids = imageIdsForLayoutStack(layout.cells, d.mode, c, t, src.studyUid, src.seriesUid);
    if (ids.length < 3) throw new Error("slices");
    if (d.mode === "web") await prefetchSeries(src.studyUid, src.seriesUid).catch(() => undefined);
    await buildMprVolume(ids, d.modality, vid, { maxBytes: d.maxBytes });
    return vid;
  };
  const dims = volumeGeomOf(d.startVolumeId)?.dims ?? [0, 0, 0];
  const director = new PhaseDirector({
    sources: d.sources,
    startIndex: d.startIndex,
    // 体積は 32 bit として多めに見積もる。
    hold: phaseHoldPlan({ volumeBytes: dims[0] * dims[1] * dims[2] * 4, phaseCount: d.sources.length, budgetBytes: d.budgetBytes }).hold,
    ensure: (i) => {
      let p = inflight.get(i);
      if (!p) {
        p = build(i).finally(() => inflight.delete(i));
        inflight.set(i, p);
      }
      return p;
    },
    read: (vid) => {
      const geom = volumeGeomOf(vid);
      return geom ? { values: [], geom } : null;
    },
    currentGeom: () => volumeGeomOf(d.currentVolumeId()),
    apply: (i, vid) => d.show(i, vid),
    release: (vid) => {
      try {
        cache.removeVolumeLoadObject(vid);
      } catch {
        /* すでに無い */
      }
    },
    blockers: () => ({ total: 0, objects: 0, measurements: 0, bone: false }),
    discard: () => undefined,
  });
  director.setStartVolume(d.startVolumeId);
  return director;
}
