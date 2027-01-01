/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 大きな DICOM SEG を、ブラウザの文字列の上限（V8 で約 512 MB）に収まる大きさに分けて読むための計画。
 *
 * 全身モデルの SEG は 80 セグメントを超え、全部のマスク（1 フレーム 512×512 の Base64 ≒ 350 KB）を 1 本の JSON に
 * すると 1 GB に近づく（2026-12-18、実肺 CT の全身 SEG で 979 MB）。`response.json()` が失敗して「SEG が無い」と
 * 区別がつかなくなっていた。見出し（番号・フレーム数）から運ぶ大きさを見積り、1 要求が上限の約 1/4 に収まるようにまとめる。
 */

/** 1 要求で運ぶ JSON の大きさの目安（バイト）。文字列の上限（約 512 MB）の約 1/4。 */
export const SEG_CHUNK_BYTES = 128 * 1024 * 1024;

/** 1 フレームの JSON の、マスク以外の分（UID・位置・キー名）の見積り。 */
const FRAME_OVERHEAD_BYTES = 350;

/** あるセグメントのフレームを JSON に載せたときの大きさの見積り（Base64 は 3 バイトを 4 文字にする）。 */
export function estimateSegmentBytes(rows: number, columns: number, frameCount: number): number {
  return frameCount * (Math.ceil((rows * columns) / 3) * 4 + FRAME_OVERHEAD_BYTES);
}

/** 画面の塗り（1 画素 1 バイト）が持てる区域番号の上限。 */
export const MASK_MAX_SEGMENT = 255;

/**
 * 区域番号を画面の塗りに入る値（1〜255）にする。Label Map の番号は 255 を超え、連番でもないので、そのまま書くと
 * 別の番号に化ける。超える番号だけを、空いているいちばん小さい番号に付け替える（名前は変えない）。
 * 1 回に渡すのは 255 区域まで（{@link planSegChunks}）。
 */
export function fitMaskNumbers<T extends { number: number }>(segments: readonly T[]): T[] {
  const used = new Set(segments.map((s) => s.number).filter((n) => n <= MASK_MAX_SEGMENT));
  let next = 1;
  return segments.map((s) => {
    if (s.number <= MASK_MAX_SEGMENT) return s;
    while (used.has(next)) next++;
    used.add(next);
    return { ...s, number: next };
  });
}

export interface SegHeader {
  number: number;
  frameCount: number;
}

export interface SegChunkPlan {
  /** 要求ごとのセグメント番号（番号の昇順を保つ）。 */
  chunks: number[][];
  /** 全体の見積り（バイト）。 */
  totalBytes: number;
  /** 1 セグメントだけで 1 要求の上限を超えるもの（あれば読めない）。 */
  oversize: { number: number; bytes: number } | null;
}

export function planSegChunks(headers: readonly SegHeader[], rows: number, columns: number, limit = SEG_CHUNK_BYTES): SegChunkPlan {
  const sorted = [...headers].filter((h) => h.frameCount > 0).sort((a, b) => a.number - b.number);
  const chunks: number[][] = [];
  let cur: number[] = [];
  let curBytes = 0;
  let totalBytes = 0;
  let oversize: SegChunkPlan["oversize"] = null;
  for (const h of sorted) {
    const bytes = estimateSegmentBytes(rows, columns, h.frameCount);
    totalBytes += bytes;
    if (bytes > limit) {
      oversize ??= { number: h.number, bytes };
      continue;
    }
    if (cur.length && (curBytes + bytes > limit || cur.length >= MASK_MAX_SEGMENT)) {
      chunks.push(cur);
      cur = [];
      curBytes = 0;
    }
    cur.push(h.number);
    curBytes += bytes;
  }
  if (cur.length) chunks.push(cur);
  return { chunks, totalBytes, oversize };
}

/** 1 セグメントが上限を超えるなど、分けても読めない SEG。理由を画面に出すために区別する。 */
export class SegTooLargeError extends Error {
  constructor(readonly segmentNumber: number, readonly bytes: number) {
    super(`SEG segment ${segmentNumber} is too large to read (~${Math.round(bytes / 1048576)} MB)`);
    this.name = "SegTooLargeError";
  }
}
