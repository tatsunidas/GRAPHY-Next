/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 塗りのスライス 1 枚に、ロックと編集の規則を当てる。ブラシ・はさみ（{@link ./ruleStrategies}）と
 * 本体の道具が同じ判定を使う。
 */
import { cache } from "@cornerstonejs/core";
import { annotation as csAnnotation, segmentation as csSeg } from "@cornerstonejs/tools";
import { getEditRules, getRuleAreas, mayWrite, type EditRules } from "./editRules";
import { groupEdits, pushEdit } from "./editHistory";
import { applyChanges, changesFrom, recordMaskEdit, type SliceVoxels } from "./maskEditRecord";
import { allMaskIds } from "./maskSaveStore";
import { getRoiMaskMeta, setRoiMaskMeta } from "./roiMaskStore";
import { rasterizeRoi, readMask } from "./roiBooleanOps";
import { getSegmentVisible } from "./segmentation";
import { valueReaderOf } from "./wandTool";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyObj = Record<string, any>;

export const isSegmentLocked = (maskId: string, segIndex: number): boolean =>
  !!getRoiMaskMeta(maskId)?.lockedSegments?.includes(segIndex);

export function setSegmentLocked(maskId: string, segIndex: number, locked: boolean): void {
  const rest = (getRoiMaskMeta(maskId)?.lockedSegments ?? []).filter((s) => s !== segIndex);
  setRoiMaskMeta(maskId, { lockedSegments: locked ? [...rest, segIndex] : rest });
}

const imageOf = (id: string): AnyObj | undefined => cache.getImage(id) as AnyObj | undefined;

export const labelmapIdsOf = (maskId: string): string[] => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return ((csSeg as any).getLabelmapImageIds?.(maskId) as string[] | undefined) ?? [];
};

/** 元画像 → その塗りの中のラベル画像。 */
const labelmapOfSource = (maskId: string, sourceId: string): string | undefined =>
  labelmapIdsOf(maskId).find((id) => imageOf(id)?.referencedImageId === sourceId);

/** 「塗れる範囲」の ROI を、この元画像の 1 枚分にまとめる。書き先の番号そのものは範囲にしない。 */
function areaOn(sourceId: string, size: number, targetId: string, targetSeg: number): Uint8Array {
  const out = new Uint8Array(size);
  const src = imageOf(sourceId);
  const cols = Number(src?.columns ?? src?.width ?? 0);
  for (const a of getRuleAreas()) {
    if (a.kind === "shape") {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const ann = (csAnnotation.state as any).getAnnotation(a.uid);
      if (ann?.metadata?.referencedImageId !== sourceId || !cols) continue;
      const fg = rasterizeRoi(ann, cols, size / cols, sourceId);
      if (fg) for (let i = 0; i < size; i++) out[i] |= fg[i] ? 1 : 0;
    } else {
      if (a.maskId === targetId && a.segIndex === targetSeg) continue;
      const lm = labelmapOfSource(a.maskId, sourceId);
      const vm = lm ? imageOf(lm)?.voxelManager : undefined;
      if (vm) for (let i = 0; i < size; i++) if (vm.getAtIndex(i) === a.segIndex) out[i] = 1;
    }
  }
  return out;
}

/** 重なりや「すべてを消す」で、同じ所を取り上げる相手。 */
function victims(targetId: string, sourceId: string, next: number, rules: EditRules): Array<{ maskId: string; vm: SliceVoxels; lm: string }> {
  const taking = next !== 0 ? rules.overwrite : rules.eraser === "all" ? "all" : "none";
  if (taking === "none") return [];
  return allMaskIds().flatMap((maskId) => {
    if (maskId === targetId) return [];
    const lm = labelmapOfSource(maskId, sourceId);
    const vm = lm ? (imageOf(lm)?.voxelManager as SliceVoxels | undefined) : undefined;
    return lm && vm ? [{ maskId, vm, lm }] : [];
  }).filter((v) => taking === "all" || (getRoiMaskMeta(v.maskId)?.segments ?? [1]).some((s) => getSegmentVisible(v.maskId, s)));
}

/** ほかの塗り ROI から取った画素の控え。 */
interface Taken {
  maskId: string;
  lm: string;
  index: number;
  before: number;
}
let taken: Taken[] = [];

export interface SliceGuard {
  /** この画素を書き換えてよいか。 */
  allows: (i: number) => boolean;
  /** 書いた（`next` が 0 なら消した）所を、規則に応じてほかの塗り ROI から取る。 */
  take: (i: number) => void;
}

/**
 * 塗り `maskId` の、元画像 `sourceId` に当たる 1 枚へ `next` を書くときの判定。
 * `current` は今の番号の読み手（省略はラベル画像から）。
 */
export function sliceGuard(maskId: string, sourceId: string, next: number, targetSeg: number, current?: SliceVoxels): SliceGuard {
  const rules = getEditRules();
  const lm = labelmapOfSource(maskId, sourceId);
  const vm = current ?? (lm ? (imageOf(lm)?.voxelManager as SliceVoxels | undefined) : undefined);
  const src = imageOf(sourceId);
  const size = src ? Number(src.columns ?? src.width) * Number(src.rows ?? src.height) : 0;
  let read: ((i: number) => number) | undefined;
  let area: Uint8Array | undefined;
  const others = victims(maskId, sourceId, next, rules);
  const locked = getRoiMaskMeta(maskId)?.lockedSegments ?? [];
  const plain = !locked.length && !rules.useRange && rules.area === "any";
  return {
    allows: (i) =>
      plain ||
      mayWrite({
        existing: vm ? vm.getAtIndex(i) : 0,
        next,
        isLocked: (s) => locked.includes(s),
        value: () => (read ??= src ? valueReaderOf(src, sourceId) : () => Number.NaN)(i),
        inArea: () => (area ??= areaOn(sourceId, size, maskId, targetSeg))[i] === 1,
        rules,
      }),
    take: (i) => {
      for (const o of others) {
        const v = o.vm.getAtIndex(i);
        if (v === 0 || isSegmentLocked(o.maskId, v)) continue;
        taken.push({ maskId: o.maskId, lm: o.lm, index: i, before: v });
        o.vm.setAtIndex(i, 0);
      }
    },
  };
}

const notify = (maskId: string, zs: number[]) =>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (csSeg as any).triggerSegmentationEvents.triggerSegmentationDataModified(maskId, zs);

/** ほかの塗り ROI から取った分を確定し、戻し方を返す（無ければ null）。画面の更新もここで知らせる。 */
export function takeSideEffects(): { undo: () => void; redo: () => void } | null {
  if (!taken.length) return null;
  const list = taken;
  taken = [];
  const byMask = new Map<string, Taken[]>();
  for (const t of list) byMask.set(t.maskId, [...(byMask.get(t.maskId) ?? []), t]);
  const parts = [...byMask].map(([maskId, items]) => {
    const ids = labelmapIdsOf(maskId);
    const at = (z: number) => imageOf(ids[z])?.voxelManager as SliceVoxels | undefined;
    const changes = changesFrom(
      items.map((t) => ({ z: ids.indexOf(t.lm), i: t.index, before: t.before })),
      at,
    );
    return { maskId, changes, at };
  });
  for (const p of parts) notify(p.maskId, p.changes.map((c) => c.z));
  const apply = (side: "before" | "after") => {
    for (const p of parts) notify(p.maskId, applyChanges(p.changes, side, p.at));
  };
  return { undo: () => apply("before"), redo: () => apply("after") };
}

/** 規則で塗れる範囲の ROI が要るのに、何も選ばれていないか。 */
export const areaMissing = (): boolean => getEditRules().area === "selected" && getRuleAreas().length === 0;

/** 塗りの中の、元画像の並び。 */
export const sourceIdsOf = (maskId: string): string[] => readMask(maskId)?.sourceIds ?? [];

/**
 * 本体の道具が塗り `maskId` に確定した変更を履歴へ積む。新しく `segIndex` になった画素は、
 * 規則に応じてほかの塗りからも取り、同じ 1 段にまとめる。
 */
export function recordToolPaint(
  maskId: string,
  labelmapIds: ReadonlyArray<string | null | undefined>,
  priors: ReadonlyArray<{ z: number; i: number; before: number }>,
  segIndex: number,
): void {
  const guards = new Map<number, SliceGuard>();
  for (const { z, i, before } of priors) {
    const lm = labelmapIds[z];
    const image = lm ? imageOf(lm) : undefined;
    const now = image?.voxelManager?.getAtIndex(i);
    if (now === before || !image) continue;
    let g = guards.get(z);
    if (!g) guards.set(z, (g = sliceGuard(maskId, image.referencedImageId as string, now, segIndex)));
    g.take(i);
  }
  const side = takeSideEffects();
  groupEdits(() => {
    recordMaskEdit(maskId, labelmapIds, priors, segIndex);
    if (side) pushEdit({ kind: "paint", targetId: maskId, undo: side.undo, redo: side.redo });
  });
}
