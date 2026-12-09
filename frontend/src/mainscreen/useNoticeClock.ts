/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { useEffect, useState } from "react";
import type { FacilityNotice } from "../settings/facilityView";
import { nextBoundary } from "./noticeView";

/** 非表示の間はタイマーが間引かれるので、境界のタイマーに加えて見直す間隔。 */
const RECHECK_MS = 30_000;
/** setTimeout の上限。超えると直ちに発火する。 */
const MAX_DELAY = 2 ** 31 - 1;

/** 掲示の開始・終了の時刻に更新される「いま」。 */
export function useNoticeClock(notices: readonly FacilityNotice[]): number {
  const [, setTick] = useState(0);
  const now = Date.now();
  const next = nextBoundary(now, notices);

  useEffect(() => {
    const bump = () => setTick((v) => v + 1);
    const every = setInterval(bump, RECHECK_MS);
    document.addEventListener("visibilitychange", bump);
    return () => {
      clearInterval(every);
      document.removeEventListener("visibilitychange", bump);
    };
  }, []);
  useEffect(() => {
    if (next === null) return;
    const id = setTimeout(() => setTick((v) => v + 1), Math.min(MAX_DELAY, Math.max(0, next - Date.now())));
    return () => clearTimeout(id);
  }, [next]);

  return now;
}
