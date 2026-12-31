/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** ストアのプラグインのメッシュを、3D 窓のシーンへ足す（自分のシリーズ向けの新しいものだけ）。 */
import vtkPolyData from "@kitware/vtk.js/Common/DataModel/PolyData";
import { listPluginSurfaces, type PluginSurfaceEntry } from "./pluginSurfaceStore";
import { addPluginSurfaceObject, findPluginSurfaceByKey, removeObject } from "./scene3d";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 頂点・三角形から vtkPolyData を作る。頂点の並びは変えない（法線を足しても頂点数が変わったら元のまま＝値の対応を守る）。 */
export function polydataFromEntry(e: Pick<PluginSurfaceEntry, "points" | "triangles">): Any {
  const pd: Any = vtkPolyData.newInstance();
  pd.getPoints().setData(e.points, 3);
  const nt = e.triangles.length / 3;
  const cells = new Uint32Array(nt * 4);
  for (let i = 0; i < nt; i++) {
    cells[i * 4] = 3;
    cells[i * 4 + 1] = e.triangles[i * 3];
    cells[i * 4 + 2] = e.triangles[i * 3 + 1];
    cells[i * 4 + 3] = e.triangles[i * 3 + 2];
  }
  pd.getPolys().setData(cells);
  return pd;
}

/**
 * このシリーズ向けで、まだ足していない（または新しい）ものを足す。`applied` は key → 足した seq（呼び出し側が持つ）。
 * 足せなかった（値が使えない）ものは、同じ seq を二度試さないよう印だけ付ける。足した数を返す。
 */
export function applyPluginSurfaces(seriesUid: string, applied: Map<string, number>): number {
  let n = 0;
  for (const e of listPluginSurfaces()) {
    if (e.seriesUid !== seriesUid) continue;
    if ((applied.get(e.key) ?? -1) >= e.seq) continue;
    applied.set(e.key, e.seq);
    if (e.removed) {
      const old = findPluginSurfaceByKey(e.key);
      if (old) removeObject(old);
      continue;
    }
    const id = addPluginSurfaceObject({
      polydata: polydataFromEntry(e),
      values: e.values,
      ...(e.color ? { color: e.color } : {}),
      ...(e.opacity !== undefined ? { opacity: e.opacity } : {}),
      info: { key: e.key, label: e.label, unit: e.unit, producer: e.producer, ...(e.disclaimer ? { disclaimer: e.disclaimer } : {}), ...(e.range ? { range: e.range } : {}) },
    });
    if (id) n++;
  }
  return n;
}
