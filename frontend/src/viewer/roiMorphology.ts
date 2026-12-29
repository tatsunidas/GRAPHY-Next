/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * ROI の整形: 選んだ塗り・面の図形の和を {@link morphology} にかけ、新しい塗りの ROI に書くか、
 * 元を上書き（塗り 1 件）・置き換え（それ以外）する。上書き・置き換えは元に戻せない（塗りの編集に undo は無い）ので、呼ぶ側が確認を取る。
 */
import { cache, metaData } from "@cornerstonejs/core";
import { annotation as csAnnotation, segmentation as csSeg } from "@cornerstonejs/tools";
import { createResultSeg, rasterizeRoi, readMask, resolveRoiStack, setScopeZFromForeground } from "./roiBooleanOps";
import { unionOnStack } from "./morphUnion";
import { removeRois } from "./roiDelete";
import { removeMaskSegment } from "./segmentation";
import { recordMaskCreate } from "./deleteUndo";
import { alignToStack } from "./maskScope";
import { isSegmentForeground } from "./maskStatsCore";
import { ensureStackMetadata, maskDepthContext } from "./maskVolume";
import { maskVolumeFromLabels, type MaskDepthContext } from "./depthVolume";
import { isEditOff, setEditOff, setRoiMaskMeta } from "./roiMaskStore";
import { morph3dProblem, morphology, type Morph3dProblem, type MorphDim, type MorphInput, type MorphOp } from "./morphology";
import { recordToolPaint, sliceGuard } from "./writeGuard";

/** 整形の入力 1 件。塗りの `segIndex` は読む値（無ければ非 0 すべて）、`writeIndex` は行の segment。 */
export type MorphOperand =
  | { kind: "painted"; maskId: string; segIndex?: number; writeIndex: number }
  | { kind: "shape"; uid: string };

export interface MorphSource {
  operands: MorphOperand[];
  stack: string[];
  /** 塗り 1 件だけのときの、各スライスに当たる labelmap の imageId（上書き先）。それ以外は null。 */
  labelmaps: (string | null)[] | null;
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

/** 選んだ ROI を読んで 1 つの前景にする。違うシリーズが混じると "series"、読めなければ null。 */
export async function loadMorphSource(operands: MorphOperand[]): Promise<MorphSource | "series" | null> {
  const masks: Array<{ operand: Extract<MorphOperand, { kind: "painted" }>; data: NonNullable<ReturnType<typeof readMask>> }> = [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const anns: any[] = [];
  for (const o of operands) {
    if (o.kind === "painted") {
      const data = readMask(o.maskId);
      if (!data) return null;
      masks.push({ operand: o, data });
    } else {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const ann = (csAnnotation.state as any).getAnnotation(o.uid);
      if (!ann?.metadata?.referencedImageId) return null;
      anns.push(ann);
    }
  }
  // 当てはめ先: いちばん長い塗りの並び、塗りが無ければ図形を表示中のスタック。
  const longest = masks.reduce<(typeof masks)[number] | null>((a, b) => (!a || b.data.sourceIds.length > a.data.sourceIds.length ? b : a), null);
  const anchor = longest ? longest.data.sourceIds[0] : (anns[0]?.metadata.referencedImageId as string | undefined);
  if (!anchor) return null;
  const stack = resolveRoiStack(anchor)?.sourceIds ?? longest?.data.sourceIds;
  if (!stack) return "series";
  await ensureStackMetadata(stack);
  const context = maskDepthContext(stack);
  const plane = metaData.get("imagePlaneModule", anchor) as { rows?: number; columns?: number } | undefined;
  const first = longest ? img(longest.data.labelmapIds[0]) : null;
  const cols = (first?.columns ?? first?.width ?? plane?.columns) as number;
  const rows = (first?.rows ?? first?.height ?? plane?.rows) as number;
  if (!context || !cols || !rows) return null;

  const shapes = [];
  for (const ann of anns) {
    const refImageId = ann.metadata.referencedImageId as string;
    if (!stack.includes(refImageId)) return "series";
    const fg = rasterizeRoi(ann, cols, rows, refImageId);
    if (!fg) return null;
    shapes.push({ refImageId, fg });
  }
  const fg = unionOnStack(
    stack, cols, rows,
    masks.map(({ operand, data }) => {
      const lm = img(data.labelmapIds[0]);
      return {
        sourceIds: data.sourceIds,
        cols: (lm?.columns ?? lm?.width) as number,
        rows: (lm?.rows ?? lm?.height) as number,
        isFg: (slice: number, i: number) => {
          const vm = img(data.labelmapIds[slice])?.voxelManager;
          return !!vm && isSegmentForeground(vm.getAtIndex(i), operand.segIndex);
        },
      };
    }),
    shapes,
  );
  if (fg === "series") return "series";

  let labelmaps: (string | null)[] | null = null;
  if (operands.length === 1 && masks.length === 1) {
    const align = alignToStack(stack, masks[0].data.sourceIds);
    if (!align) return "series";
    labelmaps = stack.map((_, s) => (align[s] >= 0 ? masks[0].data.labelmapIds[align[s]] : null));
  }

  // 面内が未校正のときは半径を画素で数える。奥行きだけ mm を混ぜられないので 3D は使わない。
  const g = context.geometry;
  const zPositions = new Array<number>(stack.length).fill(0);
  g.order.forEach((index, k) => (zPositions[index] = g.positions[k]));
  const problem3d = context.spacingKnown ? morph3dProblem(g, stack.length) : "uncalibrated";
  return {
    operands,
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

export function amountOf(src: MorphSource, fg: Uint8Array): MorphAmount {
  const { cols, rows } = src.input;
  const len = cols * rows;
  let voxels = 0;
  for (let i = 0; i < fg.length; i++) voxels += fg[i];
  const slices = src.stack.map((sourceId, s) => ({ sourceId, labels: fg.subarray(s * len, (s + 1) * len), width: cols, height: rows }));
  const mm3 = maskVolumeFromLabels(src.context, slices).volumeMm3;
  return mm3 === undefined ? { voxels } : { voxels, volumeMl: mm3 / 1000 };
}

function removeOperands(operands: MorphOperand[]): void {
  // 置き換えは塗り先の入り切りを変えない。
  const wasOff = isEditOff();
  for (const o of operands) if (o.kind === "painted") removeMaskSegment(o.maskId, o.writeIndex, { record: false });
  setEditOff(wasOff);
  removeRois(operands.flatMap((o) => (o.kind === "shape" ? [o.uid] : [])));
}

/** 前景を新しい塗り ROI に書く（元はそのまま）。`record` を切らなければ取り消せる。 */
export async function writeNewMask(
  src: MorphSource,
  fg: Uint8Array,
  name: string,
  viewportIds: string[],
  opts: { record?: boolean } = {},
): Promise<string | null> {
  const first = src.operands[0];
  const made = await createResultSeg(src.stack, viewportIds, name, first.kind === "painted" ? first.maskId : first.uid);
  if (!made) return null;
  const len = src.input.cols * src.input.rows;
  const modified: number[] = [];
  for (let s = 0; s < src.stack.length; s++) {
    const vm = img(made.labelmapIds[s])?.voxelManager;
    if (!vm || !fg.subarray(s * len, (s + 1) * len).includes(1)) continue;
    for (let i = 0; i < len; i++) if (fg[s * len + i]) vm.setAtIndex(i, 1);
    modified.push(s);
  }
  csSeg.triggerSegmentationEvents.triggerSegmentationDataModified(made.segId, modified, 1);
  setScopeZFromForeground(made.segId, src.stack, modified);
  // 元のロックは引き継がない。
  setRoiMaskMeta(made.segId, { segmentLabels: { "1": name }, lockedSegments: [] });
  if (opts.record !== false) recordMaskCreate(made.segId, () => void removeMaskSegment(made.segId, 1, { record: false }));
  return made.segId;
}

export async function runMorph(
  src: MorphSource,
  opts: { op: MorphOp; dim: MorphDim; radius: number; perObject?: boolean; output: "new" | "overwrite" | "replace"; name: string; viewportIds: string[] },
): Promise<MorphResult> {
  return writeResult(src, morphology(src.input, opts.op, opts.dim, opts.radius, opts.perObject), opts);
}

/** 計算した前景を、新しい塗り ROI・上書き・置き換えのどれかで書く。 */
export async function writeResult(
  src: MorphSource,
  res: Uint8Array,
  opts: { output: "new" | "overwrite" | "replace"; name: string; viewportIds: string[] },
): Promise<MorphResult> {
  if (!res.includes(1)) return { status: "empty" };
  const before = amountOf(src, src.input.fg);
  const len = src.input.cols * src.input.rows;
  const hasForeground = (a: Uint8Array, s: number) => a.subarray(s * len, (s + 1) * len).includes(1);

  if (opts.output !== "overwrite") {
    const made = await writeNewMask(src, res, opts.name, opts.viewportIds, { record: false });
    if (!made) return { status: "failed" };
    // 置き換え: 結果を書けた後で元を消す。
    if (opts.output === "replace") removeOperands(src.operands);
    return { status: "ok", segId: made, before, after: amountOf(src, res) };
  }

  // 上書き: 塗りが持たないスライスへは書けない。書き始める前に確かめる。
  const target = src.operands[0];
  const labelmaps = src.labelmaps;
  if (target.kind !== "painted" || !labelmaps) return { status: "failed" };
  if (labelmaps.some((id, s) => !id && hasForeground(res, s))) return { status: "partial" };
  const written = new Uint8Array(res.length);
  const modified: number[] = [];
  const own = (v: number) => isSegmentForeground(v, target.segIndex);
  const priors: { z: number; i: number; before: number }[] = [];
  labelmaps.forEach((id, s) => {
    const vm = id ? img(id)?.voxelManager : null;
    if (!vm) return;
    let touched = false;
    const guard = sliceGuard(target.maskId, src.stack[s], target.writeIndex, target.writeIndex);
    for (let i = 0; i < len; i++) {
      const cur = vm.getAtIndex(i) as number;
      const want = res[s * len + i] === 1;
      if ((own(cur) || (want && cur === 0)) && want !== own(cur) && !guard.allows(i)) {
        if (own(cur)) written[s * len + i] = 1;
        continue;
      }
      if (own(cur)) {
        if (want) written[s * len + i] = 1;
        else {
          priors.push({ z: s, i, before: cur });
          vm.setAtIndex(i, 0);
          touched = true;
        }
      } else if (want && cur === 0) {
        // 同じ塗りの別の segment の画素は奪わない。
        priors.push({ z: s, i, before: cur });
        vm.setAtIndex(i, target.writeIndex);
        written[s * len + i] = 1;
        touched = true;
      }
    }
    if (touched) modified.push(s);
  });
  // 変更したスライスは、この塗りの中での番号で知らせる。
  const m = readMask(target.maskId);
  const local = modified.map((s) => m?.labelmapIds.indexOf(labelmaps[s] as string) ?? s);
  csSeg.triggerSegmentationEvents.triggerSegmentationDataModified(target.maskId, local, target.writeIndex);
  // 控えのスライス番号は塗りの中の番号にそろえる。
  const own2local = (s: number) => m?.labelmapIds.indexOf(labelmaps[s] as string) ?? s;
  recordToolPaint(target.maskId, m?.labelmapIds ?? labelmaps, priors.map((p) => ({ ...p, z: own2local(p.z) })), target.writeIndex);
  const painted = src.stack.map((_, s) => s).filter((s) => hasForeground(written, s));
  setScopeZFromForeground(target.maskId, src.stack, painted);
  return { status: "ok", segId: target.maskId, before, after: amountOf(src, written) };
}
