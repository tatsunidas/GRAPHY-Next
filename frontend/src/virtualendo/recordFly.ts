/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 内視鏡の経路を始点から終点まで進めて、動画（MP4）にする。コマ割りは純関数。 */
import { buildStoredZip } from "../viewer/zipStore";
import { recordFrames } from "../viewer3d/recordFrames";

export const MOVIE_SEC_MIN = 2;
export const MOVIE_SEC_MAX = 120;
export const MOVIE_FPS_MIN = 5;
export const MOVIE_FPS_MAX = 60;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** 動画の長さの既定（秒）: 今の再生速度で経路を通す時間（100% で 10 秒）。 */
export const defaultMovieSeconds = (speedPct: number): number => clamp(Math.round(1000 / Math.max(1, speedPct)), 5, MOVIE_SEC_MAX);

/** コマごとの経路上の位置（始点からの mm）。最初のコマが始点、最後のコマが終点。 */
export function flyFrameArcs(lengthMm: number, seconds: number, fps: number): number[] {
  const count = Math.max(2, Math.round(clamp(seconds, MOVIE_SEC_MIN, MOVIE_SEC_MAX) * clamp(fps, MOVIE_FPS_MIN, MOVIE_FPS_MAX)));
  return Array.from({ length: count }, (_, i) => (lengthMm * i) / (count - 1));
}

export type FlyMovieResult =
  | { ok: true }
  | { ok: false; reason: "canceled" | "capture-failed" | "prepare-failed" | "encode-failed" | "save-failed"; status?: number }
  /** ffmpeg が無い。撮ったコマ（PNG の ZIP）は返す。 */
  | { ok: false; reason: "needs-ffmpeg"; zip: Uint8Array };

/** 撮って、MP4 にして、保存する。終わったら（成功・中止・失敗のどれでも）元の位置へ戻す。 */
export async function exportFlyMovie(a: {
  ctrl: { pause(): void; setArcMm(mm: number): void; getState(): { u: number; lengthMm: number } };
  seconds: number;
  fps: number;
  capture: () => Promise<Uint8Array | null>;
  encode: (zip: Uint8Array, fps: number) => Promise<Uint8Array>;
  save: (mp4: Uint8Array) => Promise<{ ok: boolean }>;
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
}): Promise<FlyMovieResult> {
  a.ctrl.pause();
  const s0 = a.ctrl.getState();
  const origin = s0.u * s0.lengthMm;
  const arcs = flyFrameArcs(s0.lengthMm, a.seconds, a.fps);
  try {
    const rec = await recordFrames({
      count: arcs.length,
      prepare: async (i) => {
        // 1 コマごとに画面へ制御を返す（進捗の表示と［中止］が効くように）
        await new Promise((r) => setTimeout(r, 0));
        a.ctrl.setArcMm(arcs[i]);
        return true;
      },
      capture: a.capture,
      onProgress: a.onProgress,
      signal: a.signal,
    });
    if (!rec.ok) return { ok: false, reason: rec.reason };
    const zip = buildStoredZip(rec.entries);
    let mp4: Uint8Array;
    try {
      mp4 = await a.encode(zip, clamp(a.fps, MOVIE_FPS_MIN, MOVIE_FPS_MAX));
    } catch (e) {
      const status = (e as { status?: number } | null)?.status;
      return status === 422 ? { ok: false, reason: "needs-ffmpeg", zip } : { ok: false, reason: "encode-failed", status };
    }
    if (a.signal?.aborted) return { ok: false, reason: "canceled" };
    return (await a.save(mp4)).ok ? { ok: true } : { ok: false, reason: "save-failed" };
  } finally {
    a.ctrl.setArcMm(origin);
  }
}
