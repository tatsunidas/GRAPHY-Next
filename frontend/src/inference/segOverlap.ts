/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** SEG の区域どうしが、同じスライスの同じ画素を持つか（1 つの塗り ROI は 1 画素に 1 区域しか持てない）。純関数。 */
export function hasOverlap(
  segments: ReadonlyArray<{ frames: ReadonlyArray<{ referencedSopInstanceUid: string | null; imagePositionPatient: ArrayLike<number> | null; mask: string }> }>,
): boolean {
  if (segments.length < 2) return false;
  const used = new Map<string, Uint8Array>();
  for (const s of segments) {
    for (const f of s.frames) {
      const key = `${f.referencedSopInstanceUid}|${f.imagePositionPatient ? Array.from(f.imagePositionPatient).join(",") : ""}`;
      const mask = Uint8Array.from(atob(f.mask), (c) => c.charCodeAt(0));
      const seen = used.get(key);
      if (!seen) used.set(key, mask.slice());
      else
        for (let i = 0; i < mask.length; i++) {
          if (!mask[i]) continue;
          if (seen[i]) return true;
          seen[i] = 1;
        }
    }
  }
  return false;
}
