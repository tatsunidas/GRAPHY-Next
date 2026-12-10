/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { useEffect, type MutableRefObject } from "react";
import { phaseReloadNeeded, type PhaseCtxLike } from "./temporalConcat";

/**
 * 窓が開いたまま、別の時相の起動が来たら読み直す（desktop は開いている窓を前面に出すだけなので、
 * そのままだと前の時相が残る）。`loaded` は、いま読み込んでいる起動情報。
 */
export function usePhaseReload(ctxKey: string, loaded: MutableRefObject<PhaseCtxLike | null>): void {
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== ctxKey || !e.newValue) return;
      let next: PhaseCtxLike | null = null;
      try {
        next = JSON.parse(e.newValue) as PhaseCtxLike;
      } catch {
        return;
      }
      if (phaseReloadNeeded(loaded.current, next)) window.location.reload();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [ctxKey, loaded]);
}
