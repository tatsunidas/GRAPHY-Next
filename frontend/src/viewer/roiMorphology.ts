/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 塗りの ROI の整形: labelmap を読んで {@link morphology} にかけ、新しい塗りの ROI に書くか、元を上書きする。
 * 上書きは元に戻せない（塗りの編集に undo は無い）ので、呼ぶ側が確認を取る。
 */
import { cache } from "@cornerstonejs/core";
import { segmentation as csSeg } from "@cornerstonejs/tools";
import { createResultSeg, readMask, resolveRoiStack, setScopeZFromForeground } from "./roiBooleanOps";
import { alignToStack } from "./maskScope";
import { isSegmentForeground } from "./maskStatsCore";
import { ensureStackMetadata, maskDepthContext } from "./maskVolume";
import { maskVolumeFromLabels, type MaskDepthContext } from "./depthVolume";
import { setRoiMaskMeta } from "./roiMaskStore";
import { morph3dProblem, morphology, type Morph3dProblem, type MorphDim, type MorphInput, type MorphOp } from "./morphology";

export interface MorphTarget {
  maskId: string;
  /** 対象の segment。undefined なら非 0 すべて（segment が 1 つの塗り）。 */
  segIndex?: number;
  /** 上書きで新しく前景になる画素に書く値。 */
  writeIndex: number;
}

export interface MorphSource {
  target: MorphTarget;
  stack: string[];
  /** スタックの各スライスに当たる labelmap の imageId（無ければ null）。 */
  labelmaps: (string | null)[];
  input: MorphInput;
  context: MaskDepthContext;
  unit: "mm" | "px";
  problem3d: Morph3dProblem | "uncalibrated" | null;
}

export interface MorphAmount {
  voxels: number;
  /** 間隔が分からないときは無い。 */
  volumeMl?: number;
}

export type MorphResult =
  | { status: "ok"; segId: string; before: MorphAmount; after: MorphAmount }
  | { status: "empty" | "partial" | "failed" };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const img = (id: string): any => cache.getImage(id);

export async function loadMorphSource(target: MorphTarget): Promise<MorphSource | null> {
  const m = readMask(target.maskId);
  if (!m) return null;
  const stack = resolveRoiStack(m.sourceIds[0])?.sourceIds ?? m.sourceIds;
  const align = alignToStack(stack, m.sourceIds);
  if (!align) return null;
  await ensureStackMetadata(stack);
  const context = maskDepthContext(stack);
  const first = img(m.labelmapIds[0]);
  const cols = (first?.columns ?? first?.width) as number;
  const rows = (first?.rows ?? first?.height) as number;
  if (!context || !cols || !rows) return null;

  const labelmaps = stack.map((_, s) => (align[s] >= 0 ? m.labelmapIds[align[s]] : null));
  const fg = new Uint8Array(cols * rows * stack.length);
  labelmaps.forEach((id, s) => {
    const vm = id ? img(id)?.voxelManager : null;
    if (!vm) return;
    const base = s * cols * rows;
    for (let i = 0; i < cols * rows; i++) if (isSegmentForeground(vm.getAtIndex(i), target.segIndex)) fg[base + i] = 1;
  });

  // 面内が未校正のときは半径を画素で数える。奥行きだけ mm を混ぜられないので 3D は使わない。
  const g = context.geometry;
  const zPositions = new Array<number>(stack.length).fill(0);
  g.order.forEach((index, k) => (zPositions[index] = g.positions[k]));
  const problem3d = context.spacingKnown ? morph3dProblem(g, stack.length) : "uncalibrated";
  return {
    target,
    stack,
    labelmaps,
    context,
    input: {
      fg, cols, rows, depth: stack.length,
      colSpacing: context.colSp, rowSpacing: context.rowSp,
      zPositions: problem3d ? undefined : zPositions,
    },
    unit: context.spacingKnown ? "mm" : "px",
    problem3d,
  };
}

function amountOf(src: MorphSource, fg: Uint8Array): MorphAmount {
  const { cols, rows } = src.input;
  const len = cols * rows;
  let voxels = 0;
  for (let i = 0; i < fg.length; i++) voxels += fg[i];
  const slices = src.stack.map((sourceId, s) => ({ sourceId, labels: fg.subarray(s * len, (s + 1) * len), width: cols, height: rows }));
  const mm3 = maskVolumeFromLabels(src.context, slices).volumeMm3;
  return mm3 === undefined ? { voxels } : { voxels, volumeMl: mm3 / 1000 };
}

export async function runMorph(
  src: MorphSource,
  opts: { op: MorphOp; dim: MorphDim; radius: number; perObject?: boolean; output: "new" | "overwrite"; name: string; viewportIds: string[] },
): Promise<MorphResult> {
  const res = morphology(src.input, opts.op, opts.dim, opts.radius, opts.perObject);
  if (!res.includes(1)) return { status: "empty" };
  const before = amountOf(src, src.input.fg);
  const len = src.input.cols * src.input.rows;
  const hasForeground = (a: Uint8Array, s: number) => a.subarray(s * len, (s + 1) * len).includes(1);

  if (opts.output === "new") {
    const made = await createResultSeg(src.stack, opts.viewportIds, opts.name, src.target.maskId);
    if (!made) return { status: "failed" };
    const modified: number[] = [];
    for (let s = 0; s < src.stack.length; s++) {
      const vm = img(made.labelmapIds[s])?.voxelManager;
      if (!vm || !hasForeground(res, s)) continue;
      for (let i = 0; i < len; i++) if (res[s * len + i]) vm.setAtIndex(i, 1);
      modified.push(s);
    }
    csSeg.triggerSegmentationEvents.triggerSegmentationDataModified(made.segId, modified, 1);
    setScopeZFromForeground(made.segId, src.stack, modified);
    setRoiMaskMeta(made.segId, { segmentLabels: { "1": opts.name } });
    return { status: "ok", segId: made.segId, before, after: amountOf(src, res) };
  }

  // 上書き: 塗りが持たないスライスへは書けない。書き始める前に確かめる。
  if (src.labelmaps.some((id, s) => !id && hasForeground(res, s))) return { status: "partial" };
  const written = new Uint8Array(res.length);
  const modified: number[] = [];
  const own = (v: number) => isSegmentForeground(v, src.target.segIndex);
  src.labelmaps.forEach((id, s) => {
    const vm = id ? img(id)?.voxelManager : null;
    if (!vm) return;
    let touched = false;
    for (let i = 0; i < len; i++) {
      const cur = vm.getAtIndex(i) as number;
      const want = res[s * len + i] === 1;
      if (own(cur)) {
        if (want) written[s * len + i] = 1;
        else {
          vm.setAtIndex(i, 0);
          touched = true;
        }
      } else if (want && cur === 0) {
        // 同じ塗りの別の segment の画素は奪わない。
        vm.setAtIndex(i, src.target.writeIndex);
        written[s * len + i] = 1;
        touched = true;
      }
    }
    if (touched) modified.push(s);
  });
  // 変更したスライスは、この塗りの中での番号で知らせる。
  const m = readMask(src.target.maskId);
  const local = modified.map((s) => m?.labelmapIds.indexOf(src.labelmaps[s] as string) ?? s);
  csSeg.triggerSegmentationEvents.triggerSegmentationDataModified(src.target.maskId, local, src.target.writeIndex);
  const painted = src.stack.map((_, s) => s).filter((s) => hasForeground(written, s));
  setScopeZFromForeground(src.target.maskId, src.stack, painted);
  return { status: "ok", segId: src.target.maskId, before, after: amountOf(src, written) };
}
