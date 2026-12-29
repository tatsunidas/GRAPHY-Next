/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * ROI の内外の置き換え: 表示中のスタックから画素・マスク・幾何を読み、派生シリーズとして保存する。
 * 画面には依存しない。画素は必ず {@link readModalitySlice} を通し、SUV 校正中はモダリティ値（Bq/mL）に戻して持つ。
 */
import { cache, metaData } from "@cornerstonejs/core";
import { annotation as csAnnotation } from "@cornerstonejs/tools";
import { httpSend } from "../http";
import { emitDbChanged } from "../dbEvents";
import { sopFromImageId } from "./imageId";
import { readModalitySlice } from "./pixelCalibration";
import { suvForImageId } from "./suvStore";
import { MixedUnitsError, commonQuantity, type PixelQuantity } from "./pixelQuantity";
import { quantityOfImage } from "./pixelQuantitySource";
import { rasterizeRoiOnStack, readMask, type RoiOperand } from "./roiBooleanOps";
import { alignToStack } from "./maskScope";
import { isSegmentForeground } from "./maskStatsCore";
import { ensureStackMetadata, maskDepthContext } from "./maskVolume";
import { dataSetOf } from "./overlayText";
import {
  addToStats, buildMaskedRequest, fillGaps, findGaps, frameIndexOf, maskDerivationText, replaceValues, toModalityValue,
  type FilledMask, type Gap, type GapFill, type MaskStructure, type MaskedFrame, type ReplaceSide, type StackLayout, type ValueStats,
} from "./maskReplace";

/** 表示中のタイルが渡すスタックの素性。 */
export interface MaskReplaceContext {
  studyUid: string;
  seriesUid: string;
  seriesDescription: string;
  modality: string;
  imageIds: string[];
}

export type MaskReplaceRefusal =
  | "modality" | "color" | "other-stack" | "not-area" | "empty" | "geometry" | "load" | "units";

export interface ReplaceRoi {
  operand: RoiOperand;
  name: string;
}

export interface MaskReplaceSource {
  context: MaskReplaceContext;
  roiNames: string[];
  structures: MaskStructure[];
  layout: StackLayout;
  gaps: Gap[];
  /** スタックの各スライス。元のインスタンスが無い（空白埋め）スライスは null。 */
  slices: Array<{
    imageId: string;
    values: Float32Array;
    imagePositionPatient: number[];
    sopInstanceUid: string;
    sopClassUid: string | null;
    frameNumber: number | null;
  } | null>;
  stats: ValueStats;
  /** SUV 校正中の乗数（表示値 = モダリティ値 × scale）。校正していなければ 1。 */
  suvScale: number;
  /** 画面で値を入れるときの単位。分からなければ空。 */
  unit: string;
  /** 保存する値（モダリティ値）の単位。分からなければ空。 */
  modalityUnit: string;
  window: { center: number; width: number };
  pixelSpacing: [number, number];
  sliceThickness: number;
  spacingBetweenSlices: number;
  imageOrientationPatient: number[];
  sourceImageType: string[];
}

const MODALITIES = new Set(["CT", "MR", "PT"]);

/** フレーム番号で元を指す SOP Class（Enhanced・Legacy Converted の CT/MR/PET）。 */
const MULTI_FRAME_SOP = new Set([
  "1.2.840.10008.5.1.4.1.1.2.1", "1.2.840.10008.5.1.4.1.1.2.2",
  "1.2.840.10008.5.1.4.1.1.4.1", "1.2.840.10008.5.1.4.1.1.4.4",
  "1.2.840.10008.5.1.4.1.1.130", "1.2.840.10008.5.1.4.1.1.128.1",
]);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyObj = any;

export async function loadMaskReplaceSource(
  context: MaskReplaceContext,
  rois: ReadonlyArray<ReplaceRoi>,
): Promise<MaskReplaceSource | MaskReplaceRefusal> {
  if (!MODALITIES.has(context.modality.toUpperCase())) return "modality";
  const ids = context.imageIds;
  if (!ids.length || !rois.length) return "empty";
  await ensureStackMetadata(ids);

  const suvScale = suvForImageId(ids[0])?.scale ?? 1;
  const slices: MaskReplaceSource["slices"] = [];
  let stats: ValueStats | null = null;
  let cols = 0, rows = 0;
  let first: { index: number; ds: AnyObj } | null = null;
  for (let s = 0; s < ids.length; s++) {
    const imageId = ids[s];
    const sop = sopFromImageId(imageId);
    if (!sop) {
      slices.push(null);
      continue;
    }
    const read = await readModalitySlice(imageId);
    const image = cache.getImage(imageId) as AnyObj;
    if (!read || !image) return "load";
    if (image.color) return "color";
    if (!cols) { cols = read.width; rows = read.height; }
    if (read.width !== cols || read.height !== rows) return "geometry";
    const values = read.values;
    if (suvScale !== 1) for (let i = 0; i < values.length; i++) values[i] /= suvScale;
    stats = addToStats(stats, values);
    const ds = dataSetOf(imageId);
    const sopClassUid: string | null = ds?.string?.("x00080016") ?? (metaData.get("sopCommonModule", imageId) as AnyObj)?.sopClassUID ?? null;
    const frame = frameIndexOf(imageId);
    const ipp = (metaData.get("imagePlaneModule", imageId) as AnyObj)?.imagePositionPatient as number[] | undefined;
    if (!ipp) return "geometry";
    first ??= { index: s, ds };
    slices.push({
      imageId,
      values,
      imagePositionPatient: Array.from(ipp),
      sopInstanceUid: sop,
      sopClassUid,
      frameNumber: frame !== null && sopClassUid && MULTI_FRAME_SOP.has(sopClassUid) ? frame + 1 : null,
    });
  }
  if (!first || !stats) return "load";

  const plane = metaData.get("imagePlaneModule", ids[first.index]) as AnyObj;
  const rowCos = plane?.rowCosines as number[] | undefined;
  const colCos = plane?.columnCosines as number[] | undefined;
  const depthContext = maskDepthContext(ids);
  if (!depthContext || !rowCos || !colCos || !plane.rowPixelSpacing || !plane.columnPixelSpacing) return "geometry";
  const g = depthContext.geometry;
  if (ids.length > 1 && (!g.iopConsistent || g.order.length !== ids.length)) return "geometry";
  // 同じ位置に 2 枚あるスタック（時相の混在など）は、前後を決められない。
  if (g.positions.some((p, k) => k > 0 && !(p - g.positions[k - 1] > 1e-3))) return "geometry";
  const layout: StackLayout = { cols, rows, order: g.order, positions: g.positions };

  const len = cols * rows;
  const shapes = new Uint8Array(len * ids.length);
  const shapeNames: string[] = [];
  const structures: MaskStructure[] = [];
  for (const { operand, name } of rois) {
    if (operand.kind === "painted") {
      const mask = readMask(operand.maskId);
      const align = mask ? alignToStack(ids, mask.sourceIds) : null;
      if (!mask || !align) return "other-stack";
      const fg = new Uint8Array(len * ids.length);
      align.forEach((m, s) => {
        const vm = m >= 0 ? (cache.getImage(mask.labelmapIds[m]) as AnyObj)?.voxelManager : null;
        if (!vm) return;
        for (let i = 0; i < len; i++) if (isSegmentForeground(vm.getAtIndex(i), operand.segIndex)) fg[s * len + i] = 1;
      });
      structures.push({ name, fg });
    } else {
      const ann = (csAnnotation.state as AnyObj).getAnnotation(operand.uid);
      const refId = ann?.metadata?.referencedImageId as string | undefined;
      const home = refId ? ids.indexOf(refId) : -1;
      if (!refId || home < 0) return "other-stack";
      const rasters = rasterizeRoiOnStack(operand.uid, ids, home, cols, rows);
      if (!rasters.size) return "not-area";
      for (const [s, raster] of rasters) for (let i = 0; i < len; i++) if (raster[i]) shapes[s * len + i] = 1;
      shapeNames.push(name);
    }
  }
  if (shapeNames.length) structures.push({ name: shapeNames.join(", "), fg: shapes });
  if (!structures.some((st) => st.fg.includes(1))) return "empty";

  const voi = metaData.get("voiLutModule", ids[first.index]) as AnyObj;
  const wc = Number(Array.isArray(voi?.windowCenter) ? voi.windowCenter[0] : voi?.windowCenter);
  const ww = Number(Array.isArray(voi?.windowWidth) ? voi.windowWidth[0] : voi?.windowWidth);
  const window = Number.isFinite(wc) && ww > 0
    ? { center: wc, width: ww }
    : { center: (stats.min + stats.max) / 2, width: Math.max(1e-6, stats.max - stats.min) };
  let quantity: PixelQuantity;
  try {
    quantity = commonQuantity(slices.flatMap((s) => (s ? [quantityOfImage(s.imageId)] : [])));
  } catch (e) {
    if (e instanceof MixedUnitsError) return "units";
    throw e;
  }

  return {
    context,
    roiNames: rois.map((r) => r.name),
    structures,
    layout,
    gaps: findGaps(structures, layout, slices.map((s) => s !== null)),
    slices,
    stats,
    suvScale,
    unit: suvForImageId(ids[0])?.unit ?? quantity.unit,
    modalityUnit: quantity.unit,
    window,
    pixelSpacing: [Number(plane.rowPixelSpacing), Number(plane.columnPixelSpacing)],
    sliceThickness: Number(plane.sliceThickness) || g.nominalSpacing,
    spacingBetweenSlices: g.nominalSpacing,
    imageOrientationPatient: [...rowCos, ...colCos],
    sourceImageType: ((first.ds?.string?.("x00080008") as string | undefined) ?? "").split("\\"),
  };
}

export interface MaskReplaceOptions {
  side: ReplaceSide;
  /** 画面の単位（SUV 校正中は SUV）。 */
  value: number;
  /** 欠けがあるときは必須。 */
  gapFill: GapFill | null;
  seriesDescription: string;
}

export type MaskReplaceResult =
  | { ok: true; seriesInstanceUid: string; instanceCount: number }
  | { ok: false; error: string };

export function filledMaskOf(source: MaskReplaceSource, gapFill: GapFill | null): FilledMask {
  return fillGaps(source.structures, source.gaps, source.layout, gapFill ?? "none");
}

export async function saveMaskedSeries(source: MaskReplaceSource, o: MaskReplaceOptions): Promise<MaskReplaceResult> {
  if (source.gaps.length && !o.gapFill) return { ok: false, error: "gap fill method is required" };
  const filled = filledMaskOf(source, o.gapFill);
  if (filled.empty.length) return { ok: false, error: "shape interpolation left empty slices" };
  const { value } = toModalityValue(source.stats, o.value, source.suvScale);
  const len = source.layout.cols * source.layout.rows;
  const frames: MaskedFrame[] = [];
  source.slices.forEach((slice, s) => {
    if (!slice) return;
    frames.push({
      values: replaceValues(slice.values, filled.fg.subarray(s * len, (s + 1) * len), o.side, value),
      imagePositionPatient: slice.imagePositionPatient,
      sourceSopInstanceUid: slice.sopInstanceUid,
      sourceSopClassUid: slice.sopClassUid,
      sourceFrameNumber: slice.frameNumber,
    });
  });
  const gapSlices = new Set(source.gaps.map((g) => g.slice)).size;
  const body = buildMaskedRequest({
    studyUid: source.context.studyUid,
    seriesUid: source.context.seriesUid,
    seriesDescription: o.seriesDescription,
    derivationDescription: maskDerivationText({
      side: o.side, value: o.value, unit: source.unit, roiNames: source.roiNames, gapSlices, gapFill: o.gapFill,
    }),
    cols: source.layout.cols,
    rows: source.layout.rows,
    pixelSpacing: source.pixelSpacing,
    sliceThickness: source.sliceThickness,
    spacingBetweenSlices: source.spacingBetweenSlices,
    imageOrientationPatient: source.imageOrientationPatient,
    sourceImageType: source.sourceImageType,
    unit: source.modalityUnit,
    frames,
  });
  try {
    const res = await httpSend<{ seriesInstanceUid: string; sopInstanceUids: string[] }>("/api/series/derived", "POST", body);
    emitDbChanged({ reason: "series-create", studyUids: [source.context.studyUid] });
    return { ok: true, seriesInstanceUid: res.seriesInstanceUid, instanceCount: res.sopInstanceUids.length };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}
