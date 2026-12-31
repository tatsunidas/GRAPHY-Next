/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 面の集まり（DICOM SEG・保存したマスク）を、表示中のシリーズの時相へ振り分ける（純関数）。
 */
import type { MaskFrameSource, MaskFramesInput, MaskSegmentSource } from "./maskFrames";
import { sopOfImageId } from "./sopOfImageId";

type Stacks = ReadonlyArray<ReadonlyArray<string>>;

function timeOfSop(stacks: Stacks): Map<string, number> {
  const out = new Map<string, number>();
  stacks.forEach((ids, t) =>
    ids.forEach((id) => {
      const sop = sopOfImageId(id);
      if (sop && !out.has(sop)) out.set(sop, t);
    }),
  );
  return out;
}

function group(input: MaskFramesInput, timeOf: (f: MaskFrameSource) => number): Map<number, MaskFramesInput> {
  const out = new Map<number, Map<number, MaskSegmentSource>>();
  for (const seg of input.segments) {
    for (const f of seg.frames) {
      const t = timeOf(f);
      let segments = out.get(t);
      if (!segments) out.set(t, (segments = new Map()));
      let part = segments.get(seg.number);
      if (!part) segments.set(seg.number, (part = { ...seg, frames: [] }));
      part.frames.push(f);
    }
  }
  return new Map([...out].sort(([a], [b]) => a - b).map(([t, segments]) => [t, { ...input, segments: [...segments.values()] }]));
}

/** 保存したマスク: 参照元の画像がある時相。どの時相にも無ければ `fallback`。 */
export function splitByPhase(input: MaskFramesInput, stacks: Stacks, fallback: number): Map<number, MaskFramesInput> {
  const index = timeOfSop(stacks);
  return group(input, (f) => (f.referencedSopInstanceUid ? index.get(f.referencedSopInstanceUid) : undefined) ?? fallback);
}

export interface SegPhasePlan {
  /** shared: 全時相が同じ形。each: 時相ごと。single: 1 つの時相の画像だけに出る塗り。 */
  mode: "shared" | "each" | "single";
  groups: Map<number, MaskFramesInput>;
  /** 参照元も時相の番号も無い面を、表示中の時相に振り分けた。 */
  byPosition: boolean;
}

/**
 * DICOM SEG の面の時相を、参照元の画像 → 時相の番号（Temporal Position Index）→ 表示中の時相、の順に決める。
 * 参照元がどの時相にも無い面は表示中の時相に回す（取り込みが「別のシリーズ」として断る）。
 */
export function planSegPhases(input: MaskFramesInput, stacks: Stacks, current: number): SegPhasePlan {
  const index = timeOfSop(stacks);
  let numbered = false;
  let byPosition = false;
  const groups = group(input, (f) => {
    const time = f.temporalPositionIndex;
    if (time != null) numbered = true;
    if (f.referencedSopInstanceUid) return index.get(f.referencedSopInstanceUid) ?? current;
    if (time != null && time >= 1 && time <= stacks.length) return time - 1;
    byPosition = true;
    return current;
  });
  const shape = (part: MaskFramesInput): string =>
    part.segments
      .map((s) => `${s.number}:${s.frames.map((f) => `${f.imagePositionPatient?.join(",") ?? ""}/${f.mask}`).sort().join(";")}`)
      .sort()
      .join("|");
  const shared = !byPosition && groups.size === stacks.length && new Set([...groups.values()].map(shape)).size === 1;
  return { mode: shared ? "shared" : numbered || groups.size > 1 ? "each" : "single", groups, byPosition };
}
