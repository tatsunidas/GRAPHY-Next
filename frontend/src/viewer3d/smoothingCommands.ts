/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 外部（main の中継）からの 3D の平滑化の設定。表示だけで、元の画素・計測・切り取りは変えない。
 * 返すのは数値と真偽と固定の語だけ。計算の完了は待たない（状態は get_3d_state の smoothingComputing で見る）。
 */
import { isValidSigmaMm } from "../viewer/volumeSmoothing";
import type { VtkSmoothingState } from "../viewer/vtkVolumeView";

export interface SmoothingView {
  setSmoothing(sigmaMm: number): boolean;
  getSmoothing(): VtkSmoothingState;
}

export async function executeSmoothingCommand(
  deps: { view: SmoothingView | null },
  cmd: { kind: string; params?: unknown },
): Promise<{ ok: boolean; data?: Record<string, unknown>; error?: string }> {
  if (cmd.kind !== "set3dSmoothing") return { ok: false, error: "bad-command" };
  if (!deps.view) return { ok: false, error: "no-volume" };
  const p = (cmd.params ?? {}) as { sigmaMm?: unknown };
  if (!isValidSigmaMm(p.sigmaMm)) return { ok: false, error: "bad-param:sigmaMm" };
  if (!deps.view.setSmoothing(p.sigmaMm)) return { ok: false, error: "bad-param:sigmaMm" };
  const s = deps.view.getSmoothing();
  if (s.unavailable) return { ok: false, error: "smoothing-unavailable" };
  return { ok: true, data: { sigmaMm: s.sigmaMm, computing: s.computing } };
}
