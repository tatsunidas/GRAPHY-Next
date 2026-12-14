/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import type { ZipEntry } from "../viewer/zipStore";

/** 録画の土台が返す結果。 */
export type RecordResult = { ok: true; entries: ZipEntry[] } | { ok: false; reason: "canceled" | "capture-failed" | "prepare-failed"; index: number };

/**
 * 1 コマずつ「画面を整える（prepare）→ 画面を取る（capture）」を count 回くり返し、PNG の並びにする。
 * 回転・フライスルー・時相など、何を動かすかは `prepare` に渡す（この関数は動かし方を知らない）。
 * 取れなかったコマがあれば、詰めずに失敗にする。中止（signal）では途中の分を返さない。
 */
export async function recordFrames(a: {
  count: number;
  prepare: (index: number) => Promise<boolean>;
  capture: () => Promise<Uint8Array | null>;
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
}): Promise<RecordResult> {
  const entries: ZipEntry[] = [];
  for (let i = 0; i < a.count; i++) {
    if (a.signal?.aborted) return { ok: false, reason: "canceled", index: i };
    if (!(await a.prepare(i))) return { ok: false, reason: "prepare-failed", index: i };
    if (a.signal?.aborted) return { ok: false, reason: "canceled", index: i };
    const png = await a.capture();
    if (!png || png.length === 0) return { ok: false, reason: "capture-failed", index: i };
    entries.push({ name: `f-${String(i + 1).padStart(5, "0")}.png`, data: png });
    a.onProgress?.(i + 1, a.count);
  }
  return { ok: true, entries };
}
