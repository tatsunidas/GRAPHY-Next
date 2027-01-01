/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 2D ビューアに表示している塗りを、MPR・Slicer の断面へ出すための状態。
 * ほかの窓へ一定の間隔で聞き、断面の元画像の患者座標に当てはめる。読むだけで、何も保存しない。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { imageLoader, metaData } from "@cornerstonejs/core";
import { requestVisibleMasks, type VisibleReply } from "../viewer/maskBridge";
import {
  buildMaskStacks, type MaskProblem, type MaskStack, type SharedMask, type SharedSegment, type SourceSlice,
} from "../viewer/mprMaskGeometry";
import { imageKey } from "../viewer/visibleMasks";
import { volumeSourcesOf } from "../viewer/volumeSources";
import { log } from "../log";

const POLL_MS = 700;
/** この回数続けて返事の無い窓の塗りは消す（窓を閉じた）。 */
const MISSES = 3;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyObj = any;

/** ボリュームの元画像の位置。位置の情報が無い画像があれば null。 */
export async function sourceSlicesOf(imageIds: readonly string[]): Promise<SourceSlice[] | null> {
  await Promise.all(
    imageIds.filter((id) => !metaData.get("imagePlaneModule", id)).map((id) => imageLoader.loadAndCacheImage(id).catch(() => null)),
  );
  const out: SourceSlice[] = [];
  for (const id of imageIds) {
    const p = metaData.get("imagePlaneModule", id) as AnyObj;
    const key = imageKey(id);
    const ipp = p?.imagePositionPatient, row = p?.rowCosines, col = p?.columnCosines;
    if (!key || !ipp || !row || !col) return null;
    out.push({
      key,
      group: String((metaData.get("generalSeriesModule", id) as AnyObj)?.seriesInstanceUID ?? ""),
      ipp: Array.from(ipp as ArrayLike<number>, Number),
      row: Array.from(row as ArrayLike<number>, Number),
      col: Array.from(col as ArrayLike<number>, Number),
      sx: Number(p.columnPixelSpacing),
      sy: Number(p.rowPixelSpacing),
      rows: Number(p.rows),
      cols: Number(p.columns),
    });
  }
  return out;
}

export interface Held {
  signature: string;
  masks: SharedMask[];
  tooLarge: boolean;
  misses: number;
}

/** 返事を取り込む。中身が変わったら true。 */
export function mergeReplies(held: Map<string, Held>, replies: readonly VisibleReply[]): boolean {
  let changed = false;
  const heard = new Set<string>();
  for (const r of replies) {
    heard.add(r.windowId);
    const cur = held.get(r.windowId);
    if (r.masks === null && cur?.signature === r.signature) {
      cur.misses = 0;
      continue;
    }
    if (r.masks === null) continue;
    held.set(r.windowId, { signature: r.signature, masks: r.masks, tooLarge: r.tooLarge, misses: 0 });
    changed ||= !!cur || r.masks.length > 0 || r.tooLarge;
  }
  for (const [id, h] of held) {
    if (heard.has(id) || ++h.misses < MISSES) continue;
    held.delete(id);
    changed ||= h.masks.length > 0 || h.tooLarge;
  }
  return changed;
}

/** 窓ごとの返事を 1 つの一覧にする（同じ保存済みの塗りは 1 回だけ）。 */
export function heldMasks(held: ReadonlyMap<string, Held>): SharedMask[] {
  const seen = new Set<string>();
  return [...held.values()].flatMap((h) => h.masks).filter((m) => {
    if (!m.id) return true;
    if (seen.has(m.id)) return false;
    seen.add(m.id);
    return true;
  });
}

export interface MaskSections {
  /** いま描くもの（隠しているときは空）。 */
  stacks: MaskStack[];
  /** 表示中の番号の一覧（隠していても数える）。 */
  items: SharedSegment[];
  problem: MaskProblem | null;
  shown: boolean;
  toggle(): void;
}

export function useMprMasks(volumeId: string | null): MaskSections {
  const [shown, setShown] = useState(true);
  const [data, setData] = useState<{ stacks: MaskStack[]; problem: MaskProblem | null }>({ stacks: [], problem: null });
  const held = useRef(new Map<string, Held>());

  useEffect(() => {
    held.current = new Map();
    setData({ stacks: [], problem: null });
    if (!volumeId) return;
    let stopped = false;
    let timer = 0;
    let sources: SourceSlice[] | null | undefined;
    const apply = () => {
      const tooLarge = [...held.current.values()].some((h) => h.tooLarge);
      const masks = heldMasks(held.current);
      if (!sources) return setData({ stacks: [], problem: masks.length || tooLarge ? "no-geometry" : null });
      const built = buildMaskStacks(sources, masks);
      setData({ stacks: built.stacks, problem: tooLarge ? "too-large" : built.problem });
    };
    const poll = async () => {
      try {
        const ids = volumeSourcesOf(volumeId) ?? [];
        if (sources === undefined) sources = await sourceSlicesOf(ids);
        const keys = ids.map(imageKey).filter((k): k is string => !!k);
        const have = Object.fromEntries([...held.current].map(([id, h]) => [id, h.signature]));
        const replies = await requestVisibleMasks(keys, have);
        if (!stopped && mergeReplies(held.current, replies)) apply();
      } catch (e) {
        log.warn("mask sharing failed", e);
      }
      if (!stopped) timer = window.setTimeout(() => void poll(), POLL_MS);
    };
    void poll();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [volumeId]);

  const items = useMemo(() => {
    const seen = new Map<string, SharedSegment>();
    for (const s of data.stacks) {
      for (const seg of s.segments) {
        if (s.slices.some((x) => x.plane)) seen.set(`${seg.label}\n${seg.color.join(",")}`, seg);
      }
    }
    return [...seen.values()];
  }, [data.stacks]);
  const empty = useMemo<MaskStack[]>(() => [], []);
  const toggle = useCallback(() => setShown((v) => !v), []);
  return { stacks: shown ? data.stacks : empty, items, problem: data.problem, shown, toggle };
}
