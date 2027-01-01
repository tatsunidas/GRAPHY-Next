/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */

/** 続けて切り替えるときでも空ける最小の間（ms）。ここで描画・バーの更新に譲る（空けないと、切替が続くあいだバーの表示が追い付かない）。 */
export const MIN_GAP_MS = 20;

/** 次の切替までの待ち（ms）。切替が終わってから待つのではなく、切替の開始から 1 周期にそろえる。遅れているときは最小の間だけ空けて続ける。 */
export function nextDelayMs(fps: number, elapsedMs: number): number {
  return Math.max(MIN_GAP_MS, 1000 / fps - elapsedMs);
}

/** 再生の実際の速さ（fps）を、直近の切替の完了時刻から測る。 */
export class PlaybackMeter {
  private times: number[] = [];
  constructor(private window = 6, private minIntervals = 4) {}

  /** 切替が終わった時刻（ms）を渡す。 */
  record(now: number): void {
    this.times.push(now);
    if (this.times.length > this.window + 1) this.times.shift();
  }

  /** 実際の fps。間隔が `minIntervals` 回に満たない間は null。 */
  fps(): number | null {
    const n = this.times.length - 1;
    if (n < this.minIntervals) return null;
    const span = this.times[this.times.length - 1] - this.times[0];
    return span > 0 ? (n * 1000) / span : null;
  }
}

/** 実際の速さが設定の何割を下回ったら「間に合っていない」とするか。 */
export const LATE_RATIO = 0.85;

export function isLate(actualFps: number | null, setFps: number): boolean {
  return actualFps !== null && actualFps < setFps * LATE_RATIO;
}
