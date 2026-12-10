/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * MPR・Slicer の窓が開いたまま別の内容の起動が来たら読み直す（desktop は開いている窓を前面に出すだけなので、
 * そのままだと前の内容が残る）。3D は `viewer3d/viewer3dCtx.ts` の判定を使う。
 */
import { useEffect, type MutableRefObject } from "react";

/** 起動情報のうち、画面に出る内容を決める部分。 */
export interface LaunchCtxLike {
  study?: { studyInstanceUid: string };
  series?: { seriesInstanceUid: string };
  range?: unknown;
  concat?: { parts: ReadonlyArray<{ study: { studyInstanceUid: string }; series: { seriesInstanceUid: string }; range?: unknown }> };
  c?: number;
  t?: number;
  phase?: { index: number; total: number };
}

/** 同じ内容を指すかのキー。起動時刻などの内容でないものは入れない。 */
export function launchKey(ctx: LaunchCtxLike): string {
  return JSON.stringify([
    ctx.study?.studyInstanceUid ?? null,
    ctx.series?.seriesInstanceUid ?? null,
    ctx.range ?? null,
    ctx.concat?.parts.map((p) => [p.study.studyInstanceUid, p.series.seriesInstanceUid, p.range ?? null]) ?? null,
    ctx.c ?? 0,
    ctx.t ?? 0,
    ctx.phase ? [ctx.phase.index, ctx.phase.total] : null,
  ]);
}

/** 読み込んでいる起動（`loaded`）と中身が違う起動が来たら読み直す。同じなら窓の中の状態を残す。 */
export function launchReloadNeeded(loaded: LaunchCtxLike | null, next: LaunchCtxLike | null): boolean {
  return !!loaded && !!next?.study && launchKey(loaded) !== launchKey(next);
}

export function useLaunchReload(ctxKey: string, loaded: MutableRefObject<LaunchCtxLike | null>): void {
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== ctxKey || !e.newValue) return;
      let next: LaunchCtxLike | null = null;
      try {
        next = JSON.parse(e.newValue) as LaunchCtxLike;
      } catch {
        return;
      }
      if (launchReloadNeeded(loaded.current, next)) window.location.reload();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [ctxKey, loaded]);
}
