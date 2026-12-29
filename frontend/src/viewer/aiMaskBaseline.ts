/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * AI の分割で［確定］した時点のマスクと、SEG に保存するまでに直した量。確定した時点のマスクは backend が
 * アプリの動いている間だけ持つ（窓をまたいで使える）。無ければ修正量は記録しない（0 を入れない）。
 */
import { apiBase } from "../apiBase";
import { httpSend } from "../http";
import { log } from "../log";
import { diceOf } from "../aireview/segDiff";
import type { RevisionMetrics } from "../aireview/revision";
import type { MaskFramesInput } from "./maskFrames";
import { decodeFrames, encodeFrames } from "./maskPersistence";

/** 塗り ROI の {@code custom} に持たせる、確定時のマスクの id の鍵。 */
export const BASELINE_KEY = "ai.baseline";

type Baseline = MaskFramesInput & { voxelMm3: number };

export async function saveBaseline(id: string, frames: MaskFramesInput, voxelMm3: number): Promise<void> {
  const res = await fetch(`${apiBase()}/api/ai-mask-baselines/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/octet-stream" },
    body: (await encodeFrames({ ...frames, voxelMm3 } as Baseline)) as BlobPart,
  });
  if (!res.ok) throw new Error(`baseline ${res.status}`);
}

export interface SavedPlane {
  sopInstanceUid: string;
  imagePositionPatient: ArrayLike<number>;
  /** 0/1 の平面の Base64。前景の無いスライスは空文字。 */
  mask: string;
}

const planeKey = (sop: string | null, ipp: ArrayLike<number> | null) =>
  `${sop}|${ipp ? [0, 1, 2].map((i) => ipp[i].toFixed(2)).join(",") : ""}`;
const bytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

/** 確定時のマスクと、保存する平面の差。純関数。 */
export function compareWithBaseline(
  base: MaskFramesInput,
  voxelMm3: number,
  saved: readonly SavedPlane[],
  label: string,
): RevisionMetrics {
  const before = new Map<string, Uint8Array>();
  for (const s of base.segments) for (const f of s.frames) before.set(planeKey(f.referencedSopInstanceUid, f.imagePositionPatient), bytes(f.mask));
  let nBefore = 0, nAfter = 0, added = 0, removed = 0;
  const count = (a: Uint8Array | undefined, b: Uint8Array | undefined) => {
    const n = (a ?? b)?.length ?? 0;
    for (let i = 0; i < n; i++) {
      const p = a?.[i] ? 1 : 0;
      const q = b?.[i] ? 1 : 0;
      nBefore += p;
      nAfter += q;
      if (q > p) added++;
      else if (p > q) removed++;
    }
  };
  for (const f of saved) {
    const key = planeKey(f.sopInstanceUid, f.imagePositionPatient);
    count(before.get(key), f.mask ? bytes(f.mask) : undefined);
    before.delete(key);
  }
  for (const rest of before.values()) count(rest, undefined);
  const ml = (v: number) => (v * voxelMm3) / 1000;
  return {
    labels: [{
      label,
      beforeVoxels: nBefore, afterVoxels: nAfter, addedVoxels: added, removedVoxels: removed,
      beforeMl: ml(nBefore), afterMl: ml(nAfter), addedMl: ml(added), removedMl: ml(removed),
      dice: diceOf(nBefore, nAfter, removed),
    }],
    reason: null,
  };
}

/** SEG の保存の後に呼ぶ。失敗しても保存は成功のまま（記録できなかったことはログに残す）。 */
export async function recordEditsSinceConfirm(
  baselineId: string,
  saved: readonly SavedPlane[],
  label: string,
  result: { seriesInstanceUid: string; sopInstanceUid: string },
): Promise<void> {
  try {
    const res = await fetch(`${apiBase()}/api/ai-mask-baselines/${baselineId}`);
    if (res.status === 404) return; // アプリを閉じた後など。確定時のマスクが無いので比べない
    if (!res.ok) throw new Error(`baseline ${res.status}`);
    const base = (await decodeFrames(new Uint8Array(await res.arrayBuffer()))) as Baseline | null;
    if (!base) throw new Error("baseline broken");
    await httpSend("/api/ai-mask-revisions", "POST", {
      seriesInstanceUid: result.seriesInstanceUid,
      sopInstanceUid: result.sopInstanceUid,
      revision: compareWithBaseline(base, base.voxelMm3, saved, label),
    });
  } catch (e) {
    log.warn("mask revision not recorded", baselineId, e);
  }
}
