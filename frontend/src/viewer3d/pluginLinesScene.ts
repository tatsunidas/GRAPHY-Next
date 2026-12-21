/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** ストアのプラグインの線の束を、3D 窓のシーンへ足す（自分のシリーズ向けの新しいものだけ）。 */
import { listPluginLines } from "./pluginLinesStore";
import { addPluginLinesObject } from "./scene3d";

/**
 * このシリーズ向けで、まだ足していない（または新しい）ものを足す。`applied` は key → 足した seq（呼び出し側が持つ）。
 * 戻りの `firstView` は、**この key を初めて足した**線が求める表示（置き換えでは返さない。複数あれば最後のもの）。
 */
export function applyPluginLines(seriesUid: string, applied: Map<string, number>): { added: number; firstView: "ortho" | "objects" | null } {
  let added = 0;
  let firstView: "ortho" | "objects" | null = null;
  for (const e of listPluginLines()) {
    if (e.seriesUid !== seriesUid) continue;
    const before = applied.get(e.key);
    if ((before ?? -1) >= e.seq) continue;
    applied.set(e.key, e.seq);
    const id = addPluginLinesObject({
      points: e.points,
      offsets: e.offsets,
      colors: e.colors,
      info: { key: e.key, label: e.label, producer: e.producer, colorSource: e.colorSource, ...(e.disclaimer ? { disclaimer: e.disclaimer } : {}) },
    });
    if (!id) continue;
    added++;
    if (before === undefined) firstView = e.view;
  }
  return { added, firstView };
}
