/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 断面表示のボリュームを組んだ元画像の ID。傾きの補正や補間で番号が合わなくなったボリュームでも、
 * 元画像の患者座標からマスクを写せるように控える。
 */
const byVolume = new Map<string, readonly string[]>();

export function registerVolumeSources(volumeId: string, imageIds: readonly string[]): void {
  byVolume.set(volumeId, [...imageIds]);
}

export const volumeSourcesOf = (volumeId: string): readonly string[] | undefined => byVolume.get(volumeId);
