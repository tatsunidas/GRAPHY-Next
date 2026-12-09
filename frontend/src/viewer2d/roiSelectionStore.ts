/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** ROI マネージャで選んでいる ROI。マネージャが閉じていれば null。 */
import type { ReplaceTargets } from "./replaceTargets";

let current: ReplaceTargets | null = null;

export function setRoiSelection(next: ReplaceTargets | null): void {
  current = next;
}

export function getRoiSelection(): ReplaceTargets | null {
  return current;
}
