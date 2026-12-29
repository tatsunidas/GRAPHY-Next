/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 本体の道具（自動選択・しきい値・Level Sets・整形の上書き）が確定した画素の変更を、編集履歴へ積む。
 * 控えるのは変わった画素の位置と前後の値だけ。
 */
import { cache } from "@cornerstonejs/core";
import { segmentation as csSeg } from "@cornerstonejs/tools";
import { pushEdit } from "./editHistory";

export interface SliceChange {
  z: number;
  index: Uint32Array;
  before: Uint16Array;
  after: Uint16Array;
}
export interface SliceVoxels {
  getAtIndex: (i: number) => number;
  setAtIndex: (i: number, v: number) => void;
}

/** スライスごとの「書く前の値」と現在の値から、変わった画素だけを取り出す。 */
export function changesFrom(
  priors: Iterable<{ z: number; i: number; before: number }>,
  voxelsAt: (z: number) => SliceVoxels | undefined,
): SliceChange[] {
  const bySlice = new Map<number, { index: number[]; before: number[]; after: number[] }>();
  for (const { z, i, before } of priors) {
    const vm = voxelsAt(z);
    if (!vm) continue;
    const after = vm.getAtIndex(i);
    if (after === before) continue;
    let s = bySlice.get(z);
    if (!s) bySlice.set(z, (s = { index: [], before: [], after: [] }));
    s.index.push(i);
    s.before.push(before);
    s.after.push(after);
  }
  return [...bySlice].map(([z, s]) => ({
    z,
    index: Uint32Array.from(s.index),
    before: Uint16Array.from(s.before),
    after: Uint16Array.from(s.after),
  }));
}

/** 変更を書き戻す。書き戻し先が 1 枚でも無ければ、何も書かずに例外にする。 */
export function applyChanges(
  changes: ReadonlyArray<SliceChange>,
  side: "before" | "after",
  voxelsAt: (z: number) => SliceVoxels | undefined,
): number[] {
  const targets = changes.map((c) => {
    const vm = voxelsAt(c.z);
    if (!vm) throw new Error(`mask slice ${c.z} is gone`);
    return { c, vm };
  });
  for (const { c, vm } of targets) for (let k = 0; k < c.index.length; k++) vm.setAtIndex(c.index[k], c[side][k]);
  return changes.map((c) => c.z);
}

const voxelsOf = (imageId: string | null | undefined): SliceVoxels | undefined =>
  imageId ? (cache.getImage(imageId) as { voxelManager?: SliceVoxels } | undefined)?.voxelManager : undefined;

/** 確定した塗りの変更を積む。`labelmapIds[z]` が、スライス z のラベル画像。 */
export function recordMaskEdit(
  segId: string,
  labelmapIds: ReadonlyArray<string | null | undefined>,
  priors: Iterable<{ z: number; i: number; before: number }>,
  segIndex?: number,
): void {
  const at = (z: number) => voxelsOf(labelmapIds[z]);
  const changes = changesFrom(priors, at);
  if (!changes.length) return;
  const apply = (side: "before" | "after") => {
    const zs = applyChanges(changes, side, at);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (csSeg as any).triggerSegmentationEvents.triggerSegmentationDataModified(segId, zs, segIndex);
  };
  pushEdit({ kind: "paint", targetId: segId, undo: () => apply("before"), redo: () => apply("after") });
}
