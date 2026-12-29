/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import type { PluginVolume } from "./pluginTypes";

const origins = new WeakMap<PluginVolume, { unit: string; scale: number }>();

/** 読み込んだ体積の、モダリティ値の単位と、値に掛かっている校正（SUV など）の倍率を控える。 */
export function setModalityOrigin(volume: PluginVolume, origin: { unit: string; scale: number }): void {
  origins.set(volume, origin);
}

export function modalityOriginOf(volume: PluginVolume): { unit: string; scale: number } | undefined {
  return origins.get(volume);
}
