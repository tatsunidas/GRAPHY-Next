/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { buildStoredZip } from "../viewer/zipStore";
import type { PhaseDirector } from "../viewer/phaseDirector";
import { recordFrames } from "./recordFrames";

export type PhaseMovieResult =
  | { ok: true }
  | { ok: false; reason: "canceled" | "capture-failed" | "prepare-failed" | "encode-failed" | "needs-ffmpeg" | "save-failed"; status?: number };

/**
 * 全時相を 1 周した MP4 を作って保存する。終わったら（成功・中止・失敗のどれでも）元の時相へ戻す。
 * 画素から作った物がある状態では呼ばない（呼び出し側が押せなくする。ここでも goTo が blocked を返せば失敗にする）。
 */
export async function exportPhaseMovie(a: {
  director: PhaseDirector;
  fps: number;
  capture: () => Promise<Uint8Array | null>;
  encode: (zip: Uint8Array, fps: number) => Promise<Uint8Array>;
  save: (mp4: Uint8Array) => Promise<{ ok: boolean }>;
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
}): Promise<PhaseMovieResult> {
  const d = a.director;
  d.stop();
  const origin = d.getState().index;
  const count = d.getState().count;
  try {
    const rec = await recordFrames({
      count,
      prepare: async (i) => (await d.goTo(i)).ok,
      capture: a.capture,
      onProgress: a.onProgress,
      signal: a.signal,
    });
    if (!rec.ok) return { ok: false, reason: rec.reason };
    let mp4: Uint8Array;
    try {
      mp4 = await a.encode(buildStoredZip(rec.entries), a.fps);
    } catch (e) {
      const status = (e as { status?: number } | null)?.status;
      return status === 422 ? { ok: false, reason: "needs-ffmpeg", status } : { ok: false, reason: "encode-failed", status };
    }
    if (a.signal?.aborted) return { ok: false, reason: "canceled" };
    const saved = await a.save(mp4);
    return saved.ok ? { ok: true } : { ok: false, reason: "save-failed" };
  } finally {
    if (d.getState().index !== origin) await d.goTo(origin);
  }
}
