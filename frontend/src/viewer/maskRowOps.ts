/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** ROI マネージャの「差（A − B）」と、塗り ROI の行の複製・反転・中身の消去・移動。 */
import { cache } from "@cornerstonejs/core";
import { segmentation as csSeg } from "@cornerstonejs/tools";
import { invertMask, offsetInVoxels, shiftMask, subtractMasks } from "./maskOps";
import { isSegmentForeground } from "./maskStatsCore";
import { recordMaskEdit } from "./maskEditRecord";
import { amountOf, loadMorphSource, writeNewMask, type MorphAmount, type MorphOperand, type MorphSource } from "./roiMorphology";
import { isSegmentLocked } from "./writeGuard";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyObj = Record<string, any>;

export interface Subtraction {
  src: MorphSource;
  result: Uint8Array;
  a: MorphAmount;
  overlap: MorphAmount;
  out: MorphAmount;
}

/** A と、B の和を読んで引く。並びが違えば "series"、読めなければ null。 */
export async function loadSubtraction(a: MorphOperand, bs: MorphOperand[]): Promise<Subtraction | "series" | null> {
  const src = await loadMorphSource([a]);
  if (!src || src === "series") return src;
  const sub = await loadMorphSource(bs);
  if (!sub || sub === "series") return sub;
  if (sub.stack.join("\n") !== src.stack.join("\n") || sub.input.fg.length !== src.input.fg.length) return "series";
  const result = subtractMasks(src.input.fg, sub.input.fg);
  const overlap = subtractMasks(src.input.fg, result);
  return { src, result, a: amountOf(src, src.input.fg), overlap: amountOf(src, overlap), out: amountOf(src, result) };
}

export async function duplicateMask(o: MorphOperand, name: string, viewportIds: string[]): Promise<string | null> {
  const src = await loadMorphSource([o]);
  return !src || src === "series" ? null : writeNewMask(src, src.input.fg, name, viewportIds);
}

export async function invertMaskRoi(o: MorphOperand, name: string, viewportIds: string[]): Promise<string | null> {
  const src = await loadMorphSource([o]);
  return !src || src === "series" ? null : writeNewMask(src, invertMask(src.input.fg), name, viewportIds);
}

type Painted = Extract<MorphOperand, { kind: "painted" }>;

/** 行の番号の画素を、`want`（z-major の 0/1）の形に書き換える。ほかの番号の画素は変えない。 */
function rewrite(o: Painted, src: MorphSource, want: (at: number) => boolean): number {
  const labelmaps = src.labelmaps;
  if (!labelmaps || isSegmentLocked(o.maskId, o.writeIndex)) return 0;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const ids = (((csSeg as any).getLabelmapImageIds?.(o.maskId) as string[] | undefined) ?? []);
  const len = src.input.cols * src.input.rows;
  const priors: { z: number; i: number; before: number }[] = [];
  const modified: number[] = [];
  labelmaps.forEach((id, s) => {
    const vm = id ? (cache.getImage(id) as AnyObj | undefined)?.voxelManager : undefined;
    if (!id || !vm) return;
    const z = ids.indexOf(id);
    let touched = false;
    for (let i = 0; i < len; i++) {
      const before = vm.getAtIndex(i) as number;
      const own = isSegmentForeground(before, o.segIndex);
      const next = want(s * len + i) ? (own ? before : before === 0 ? o.writeIndex : before) : own ? 0 : before;
      if (next === before) continue;
      priors.push({ z, i, before });
      vm.setAtIndex(i, next);
      touched = true;
    }
    if (touched) modified.push(z);
  });
  if (modified.length) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (csSeg as any).triggerSegmentationEvents.triggerSegmentationDataModified(o.maskId, modified, o.writeIndex);
    recordMaskEdit(o.maskId, ids, priors, o.writeIndex);
  }
  return priors.length;
}

/** 中身を消す（行は残す）。 */
export async function clearMask(o: Painted): Promise<boolean> {
  const src = await loadMorphSource([o]);
  if (!src || src === "series") return false;
  rewrite(o, src, () => false);
  return true;
}

export interface ShiftResult {
  /** 画像の外へ出て消えた画素の数。 */
  lost: number;
}

/** 右・下・次のスライスの向きへ mm で移す。全部が外へ出る移動はしない（"empty"）。 */
export async function shiftMaskRoi(o: Painted, mm: { right: number; down: number; next: number }): Promise<ShiftResult | "empty" | "noSlice" | null> {
  const src = await loadMorphSource([o]);
  if (!src || src === "series") return null;
  const { cols, rows, depth, colSpacing, rowSpacing, zPositions } = src.input;
  const slice = zPositions && depth > 1 ? Math.abs(zPositions[depth - 1] - zPositions[0]) / (depth - 1) : 0;
  const known = src.unit === "mm";
  // スライスの位置が揃っていないと、スライス方向の mm を枚数にできない。
  if (mm.next !== 0 && depth > 1 && !slice) return "noSlice";
  const offset = offsetInVoxels(mm, { col: known ? colSpacing : 0, row: known ? rowSpacing : 0, slice });
  const { out, lost } = shiftMask(src.input.fg, { cols, rows, depth }, offset);
  if (!out.includes(1)) return "empty";
  rewrite(o, src, (at) => out[at] === 1);
  return { lost };
}
