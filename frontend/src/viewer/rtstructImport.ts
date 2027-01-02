/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * DICOM RTSTRUCT 読込 → 塗り（Mask）の復元。
 *
 * backend `/api/dicom/rtstruct` が返す構造（患者座標 mm の輪郭群）を、**表示中の source シリーズ**へ
 * 構造ごとに 1 つの Mask（labelmap の segment 1）として復元する。穴は別の閉輪郭で入っているので、
 * 輪郭ごとに ROI にして足すと穴が埋まる。同じスライスの閉輪郭をまとめて偶奇判定で塗る
 * （`rtstructRaster.ts`）。スライスは ContourImage の ReferencedSOPInstanceUID（複数フレームの画像は
 * フレーム番号か輪郭の位置も使う）を表示中スタックに対応付けて決め、決まらない輪郭は別のスライスに置かず読み飛ばす。
 * 点（POINT）と開いた線（OPEN_PLANAR）は塗りにせず、点 ROI・折れ線 ROI（注釈）として戻す。
 * 現在表示中スタディの RTSTRUCT シリーズ（Modality=RTSTRUCT）をまとめて取り込む。
 */
import { cache, getRenderingEngines, imageLoader, metaData, utilities as csUtils } from "@cornerstonejs/core";
import { annotation as csAnnotation, segmentation as csSeg, utilities as csToolsUtil } from "@cornerstonejs/tools";
import { scopeBaseOf } from "./phaseRoi";
import { getViewerContext } from "./viewerContext";
import { setRoiMaskMeta } from "./roiMaskStore";
import { createResultSeg, setScopeZFromForeground } from "./roiBooleanOps";
import { worldToImageCoords } from "./imageCoords";
import { rasterizeStructure, type ContourReject, type ContourSlice, type StructureShape } from "./rtstructRaster";
import { frameNumberOfImageId, sourceOfImageId } from "./imageId";
import { ippToleranceMm } from "./segFramePlacement";
import { addSavedRoiToViewport } from "./roiRestore";
import { CONTOUR_TOOL_NAMES, SPLINE_TYPE_LINEAR } from "./roiContourTools";
import { POINT_ROI_TOOL_NAME } from "./pointRoiTool";
import { fetchSeries, readDicomRtStruct, type RtStructImportRoi } from "../api";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyObj = Record<string, any>;

function firstBaseViewport(): AnyObj | null {
  let fallback: AnyObj | null = null;
  for (const e of getRenderingEngines() ?? []) {
    for (const vp of (e as AnyObj)?.getViewports?.() ?? []) {
      const ids = (vp as AnyObj).getImageIds?.() as string[] | undefined;
      if (!ids?.length) continue;
      if (getViewerContext((vp as AnyObj).id)) return vp;
      fallback ??= vp;
    }
  }
  return fallback;
}

function sopOf(imageId: string): string | null {
  const m = /\/instances\/([^/]+)\//.exec(imageId);
  return m ? decodeURIComponent(m[1]) : null;
}

/** 構造 1 つの取り込み結果（結果の窓の 1 行）。 */
export interface RtStructOutcome {
  name: string;
  /** 作った塗りの ROI の数。 */
  masks: number;
  /** 戻した点・折れ線の ROI の数。 */
  shapes: number;
  skippedByType: Record<string, number>;
  rejected: Record<ContourReject, number>;
}

/** 読み込めなかった輪郭があるか。 */
export const hasRtProblem = (o: RtStructOutcome): boolean =>
  Object.values(o.rejected).some((n) => n > 0) || Object.keys(o.skippedByType).length > 0;

export interface RtStructImportResult {
  /** 復元した構造の数（塗り・点・線のどれかが 1 つでも戻ったもの）。 */
  structureCount: number;
  /** 戻した点・折れ線の ROI の数。 */
  shapeCount: number;
  outcomes: RtStructOutcome[];
}

/** 点・折れ線を注釈として足す。足せたら true。 */
function addShape(shape: StructureShape, roi: RtStructImportRoi, vp: AnyObj): boolean {
  const imageIds = vp.getImageIds() as string[];
  const imageId = imageIds[shape.z];
  const sop = imageId ? sopOf(imageId) : null;
  if (!sop) return false;
  const ctx = getViewerContext(vp.id);
  const scope = ctx ? { ...scopeBaseOf(ctx), z: shape.z, c: ctx.c } : undefined;
  const uid = csUtils.uuidv4();
  const line = shape.kind === "line";
  const ok = addSavedRoiToViewport(
    {
      roiUid: uid,
      tool: line ? CONTOUR_TOOL_NAMES.polyline : POINT_ROI_TOOL_NAME,
      sopInstanceUid: sop,
      points: shape.points,
      ...(line ? { polyline: shape.points, isOpenContour: true, splineType: SPLINE_TYPE_LINEAR } : {}),
      label: roi.name,
      scope,
    },
    imageId,
    vp as Parameters<typeof addSavedRoiToViewport>[2],
    { sliceIndex: shape.z, patientKey: ctx?.patientKey ?? "", seriesLabel: ctx?.seriesLabel },
  );
  if (ok && roi.color && roi.color.length >= 3) {
    (csAnnotation.config.style as AnyObj).setAnnotationStyles(uid, { color: `rgb(${roi.color[0]}, ${roi.color[1]}, ${roi.color[2]})` });
  }
  return ok;
}

/** 表示中の並びを、輪郭の置き場所を決める形にする。参照される画像は、面の情報が要るので先に読む。 */
async function contourSlices(imageIds: string[], roi: RtStructImportRoi): Promise<ContourSlice[]> {
  const referenced = new Set(roi.contours.map((c) => c.referencedSopInstanceUid));
  await Promise.all(
    imageIds.filter((id) => referenced.has(sopOf(id))).map((id) => imageLoader.loadAndCacheImage(id).catch(() => null)),
  );
  return imageIds.map((id) => {
    const sop = sopOf(id);
    if (!sop || !referenced.has(sop)) return { sop, frameNumber: null, plane: null };
    const m = metaData.get("imagePlaneModule", id) as AnyObj | undefined;
    const plane = m?.imagePositionPatient && m.rowCosines && m.columnCosines
      ? { ipp: m.imagePositionPatient, rowCosines: m.rowCosines, columnCosines: m.columnCosines, tolMm: ippToleranceMm(m.rowPixelSpacing, m.columnPixelSpacing) }
      : null;
    return { sop, frameNumber: frameNumberOfImageId(id), tile: sourceOfImageId(id).tile, plane };
  });
}

/** 構造 1 つを表示中スタックへ復元。何も戻らなければ false。 */
async function restoreStructure(
  roi: RtStructImportRoi,
  vp: AnyObj,
  res: RtStructImportResult,
): Promise<boolean> {
  const imageIds = vp.getImageIds() as string[];
  const ctx = getViewerContext(vp.id);
  const stack = await contourSlices(imageIds, roi);
  const first = cache.getImage(imageIds[0]) as AnyObj | undefined;
  const cols = (first?.columns ?? first?.width) as number;
  const rows = (first?.rows ?? first?.height) as number;
  if (!cols || !rows) return false;

  const r = rasterizeStructure(
    roi.contours,
    stack,
    (z, w) => worldToImageCoords(imageIds[z], w),
    cols,
    rows,
  );
  const outcome: RtStructOutcome = { name: roi.name, masks: 0, shapes: 0, skippedByType: r.skippedByType, rejected: r.rejected };
  res.outcomes.push(outcome);
  const shapes = r.shapes.filter((s) => addShape(s, roi, vp)).length;
  res.shapeCount += shapes;
  outcome.shapes = shapes;
  if (shapes) csToolsUtil.triggerAnnotationRenderForViewportIds([vp.id]);
  if (!r.slices.size) return shapes > 0;

  const made = await createResultSeg(imageIds, [vp.id], roi.name, "");
  if (!made) return shapes > 0;
  const zs: number[] = [];
  for (const [z, fg] of r.slices) {
    const vm = (cache.getImage(made.labelmapIds[z]) as AnyObj | undefined)?.voxelManager;
    if (!vm) continue;
    for (let i = 0; i < fg.length; i++) if (fg[i]) vm.setAtIndex(i, 1);
    zs.push(z);
  }
  if (!zs.length) return shapes > 0;
  outcome.masks = 1;
  csSeg.triggerSegmentationEvents.triggerSegmentationDataModified(made.segId, zs, 1);
  const zMin = Math.min(...zs);
  const scope = ctx
    ? { ...scopeBaseOf(ctx), z: zMin, c: ctx.c }
    : undefined;
  setRoiMaskMeta(made.segId, {
    patientKey: ctx?.patientKey,
    seriesLabel: ctx?.seriesLabel,
    scope,
    origin: scope,
    label: roi.name,
    segmentLabels: { "1": roi.name },
  });
  setScopeZFromForeground(made.segId, imageIds, zs);
  if (roi.color && roi.color.length >= 3) {
    try {
      (csSeg.config.color as AnyObj).setSegmentIndexColor(vp.id, made.segId, 1, [roi.color[0], roi.color[1], roi.color[2], 255]);
    } catch { /* ignore */ }
  }
  return true;
}

/**
 * 表示中スタディの RTSTRUCT シリーズをすべて読み、表示中 source シリーズへ構造ごとの Mask を復元する。
 * structureCount=0 なら対象 RTSTRUCT 無し or 復元不可。
 */
export async function importRtStructForCurrentView(): Promise<RtStructImportResult> {
  const res: RtStructImportResult = { structureCount: 0, shapeCount: 0, outcomes: [] };
  const vp = firstBaseViewport();
  const ctx = vp ? getViewerContext(vp.id) : null;
  if (!vp || !ctx?.studyUid) return res;
  const seriesList = await fetchSeries(ctx.studyUid).catch(() => []);
  const rtSeries = seriesList.filter((s) => (s.modality ?? "").toUpperCase() === "RTSTRUCT");
  for (const s of rtSeries) {
    const rois = await readDicomRtStruct(ctx.studyUid, s.seriesInstanceUid).catch(() => []);
    for (const roi of rois) {
      if (await restoreStructure(roi, vp, res)) res.structureCount++;
    }
  }
  return res;
}
