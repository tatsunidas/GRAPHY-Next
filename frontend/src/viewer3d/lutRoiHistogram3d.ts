/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * LUT 詳細設定の「ROI 内のみ」の 3D: シーン一覧で選んでいる ROI（labelmap）の内側の画素。
 */
import { addHistogram, LUT_HIST_BINS } from "../viewer/lutContext";
import type { LutRoiResult } from "../viewer/lutRoiHistogramCore";
import type { LutRoiSource } from "../viewer/lutRoiSource";
import type { LabelVolume, VolumeGeom } from "../viewer/labelVolume";
import { maskToDisplayGrid } from "./maskToDisplayGrid";
import { getObjectLabelVolume } from "./scene3d";
import { getSceneObjects, selectSceneObject, subscribeSceneObjects } from "./scene3dStore";

/** 表示しているボリューム（切り取り前の校正済みの値と格子）。 */
export interface LutRoi3dVolume {
  scalars: ArrayLike<number>;
  geom: VolumeGeom;
  unit: string;
}

/** ROI の内側の画素の度数。`mask` は表示格子の 0/1。 */
export function histogramInMask(mask: ArrayLike<number>, scalars: ArrayLike<number>, lo: number, hi: number): LutRoiResult {
  const values: number[] = [];
  let outOfRange = 0;
  const n = Math.min(mask.length, scalars.length);
  for (let i = 0; i < n; i++) {
    if (!mask[i]) continue;
    const v = scalars[i];
    if (!Number.isFinite(v)) continue;
    values.push(v);
    if (v < lo || v > hi) outOfRange++;
  }
  if (!values.length) return { ok: false, reason: "noPixels", excluded: 0 };
  const counts = new Array<number>(LUT_HIST_BINS).fill(0);
  addHistogram(counts, values, lo, hi);
  return { ok: true, counts, pixels: values.length, outOfRange, excluded: 0 };
}

export function createLutRoiSource3d(getVolume: () => LutRoi3dVolume | null): LutRoiSource {
  // 色や不透明度の変更でもシーンは通知するので、中身が同じなら数え直さない。
  let cached: { lv: LabelVolume; scalars: ArrayLike<number>; lo: number; hi: number; result: LutRoiResult } | null = null;
  const selected = () => getSceneObjects().find((o) => o.selected);
  return {
    targets: ["selected"],
    subscribe: subscribeSceneObjects,
    rois: () => {
      const sel = selected();
      return {
        items: getSceneObjects()
          .filter((o) => o.kind === "roi")
          .map((o) => ({ id: o.id, name: o.name })),
        selectedId: sel?.kind === "roi" ? sel.id : null,
      };
    },
    selectRoi: (id) => selectSceneObject(id),
    compute: async ({ lo, hi, unit }) => {
      const sel = selected();
      if (!sel) return { ok: false, reason: "noSelection", excluded: 0 };
      if (sel.kind === "mesh") return { ok: false, reason: "mesh", excluded: 0 };
      if (sel.kind !== "roi") return { ok: false, reason: "noArea", excluded: 0 };
      const volume = getVolume();
      const lv = getObjectLabelVolume(sel.id);
      if (!volume || !lv) return { ok: false, reason: "unreadable", excluded: 0 };
      if (volume.unit !== unit) return { ok: false, reason: "unitChanged", excluded: 0 };
      if (cached && cached.lv === lv && cached.scalars === volume.scalars && cached.lo === lo && cached.hi === hi) return cached.result;
      const result = histogramInMask(maskToDisplayGrid(lv, volume.geom), volume.scalars, lo, hi);
      cached = { lv, scalars: volume.scalars, lo, hi, result };
      return result;
    },
  };
}
