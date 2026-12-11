/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 左パネルのシリーズ行のサムネイル（純ロジック。Cornerstone にも通信にも依存しない）。
 *
 * - 代表画像は**中央**のインスタンス（端のスライスは空気だけで何も写らないことが多い）。
 * - 表示状況の枠は 4 状態。色だけに頼らず印を併記する（`SeriesThumb.tsx`）。
 * - 取得は同時数を絞り、画面から外れた未着手の分は取り消す。
 */

export interface ThumbInstance {
  sopInstanceUid: string;
  instanceNumber: number | null;
}

export interface ThumbTarget {
  sopUid: string;
  /** 多フレーム 1 枚物のときだけ（0 起点。`imageIdForFrame` と同じ）。 */
  frame?: number;
  /**
   * レイアウトから決めた imageId（多フレーム 1 枚物のとき）。ビューアと同じ規則（`imageIdOfLayoutCell`）。
   * 無ければ `sopUid`・`frame` から従来の指定で組む。
   */
  imageId?: string;
}

/**
 * レイアウトのセルから、サムネイルの代表（`sopUid`・`frame`）に当たるものを選ぶ。
 * 同じ SOP・同じフレームがあればそれ、無ければ（専用の展開が無い多フレームで、セルがフレームを持たない場合）同じ SOP の最初のセル。
 */
export function findLayoutCell<C extends { sopInstanceUid: string; frame?: number }>(
  cells: readonly C[] | null | undefined,
  sopUid: string,
  frame: number,
): C | null {
  if (!cells) return null;
  return cells.find((c) => c.sopInstanceUid === sopUid && c.frame === frame) ?? cells.find((c) => c.sopInstanceUid === sopUid) ?? null;
}

/**
 * 代表画像を選ぶ。InstanceNumber の昇順（欠けたものは取得順で末尾）の `floor(n/2)` 番目。
 * 1 インスタンスが多フレームなら、中央のフレーム `floor(frames/2)`。
 */
export function pickRepresentative(
  instances: readonly ThumbInstance[],
  numberOfFrames?: number | null,
): ThumbTarget | null {
  if (instances.length === 0) return null;
  if (instances.length === 1) {
    const f = numberOfFrames ?? 0;
    return f > 1
      ? { sopUid: instances[0].sopInstanceUid, frame: Math.floor(f / 2) }
      : { sopUid: instances[0].sopInstanceUid };
  }
  const order = instances.map((ins, i) => ({ ins, i }));
  order.sort((a, b) => {
    const an = a.ins.instanceNumber;
    const bn = b.ins.instanceNumber;
    if (an == null && bn == null) return a.i - b.i;
    if (an == null) return 1;
    if (bn == null) return -1;
    return an - bn || a.i - b.i;
  });
  return { sopUid: order[Math.floor(order.length / 2)].ins.sopInstanceUid };
}

export type ThumbState = "idle" | "shown" | "active" | "nonImage";

/** 枠の状態。画像でないものが最優先、次に操作中、表示中、未表示。 */
export function thumbState(o: { renderable: boolean; loaded: boolean; focused: boolean }): ThumbState {
  if (!o.renderable) return "nonImage";
  if (o.loaded && o.focused) return "active";
  return o.loaded ? "shown" : "idle";
}

/** 同時に走らせる取得の上限。 */
export const THUMB_CONCURRENCY = 3;

export interface ThumbJob {
  cancel(): void;
}

/**
 * 同時実行数を絞る待ち行列。`run` を返すジョブは、始まる前なら `cancel` で取り消せる
 * （始まったものは止めない）。先着順。
 */
export function createLimiter(max: number) {
  let running = 0;
  let peak = 0;
  const queue: Array<{ run: () => Promise<void>; cancelled: boolean }> = [];
  const pump = () => {
    while (running < max && queue.length > 0) {
      const item = queue.shift()!;
      if (item.cancelled) continue;
      running++;
      peak = Math.max(peak, running);
      item.run().finally(() => {
        running--;
        pump();
      });
    }
  };
  return {
    enqueue(run: () => Promise<void>): ThumbJob {
      const item = { run, cancelled: false };
      queue.push(item);
      pump();
      return {
        cancel() {
          item.cancelled = true;
        },
      };
    },
    /** 今走っている数。 */
    running: () => running,
    /** これまでの同時実行の最大。 */
    peak: () => peak,
    /** 待っている（取り消されていない）数。 */
    waiting: () => queue.filter((q) => !q.cancelled).length,
  };
}

/** シリーズ UID → 代表画像（セッション内キャッシュ）。 */
const targetCache = new Map<string, Promise<ThumbTarget | null>>();

export function cachedTarget(
  seriesUid: string,
  load: () => Promise<ThumbTarget | null>,
): Promise<ThumbTarget | null> {
  let p = targetCache.get(seriesUid);
  if (!p) {
    p = load().catch((e) => {
      targetCache.delete(seriesUid); // 失敗は残さない（次に行が見えたとき取り直す）
      throw e;
    });
    targetCache.set(seriesUid, p);
  }
  return p;
}

export function resetThumbCacheForTest(): void {
  targetCache.clear();
}
