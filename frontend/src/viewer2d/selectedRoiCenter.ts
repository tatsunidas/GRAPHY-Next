/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 選択中の ROI（1 件目）の中心（患者座標 LPS mm）。幾何の無い画像の ROI は null。 */
import { annotation as csAnnotation } from "@cornerstonejs/tools";
import { polygonCentroid3d, type Vec } from "../viewer/patientBox";
import { readRoiWorldEntry } from "../viewer/roiClipboard";

export function selectedRoiCenter(): Vec | null {
  const uid = csAnnotation.selection.getAnnotationsSelected()?.[0];
  const roi = uid ? readRoiWorldEntry(uid) : null;
  if (!roi?.hasGeometry) return null;
  // 円の handles は中心と円周上の点。閉じた輪郭は面積の重心、ほか（点・矩形・楕円）は頂点の平均。
  if (roi.tool.startsWith("CircleROI")) return roi.pointsWorld[0] as Vec;
  if (roi.polylineWorld.length >= 3) return polygonCentroid3d(roi.polylineWorld);
  const points = roi.pointsWorld;
  return [0, 1, 2].map((a) => points.reduce((s, p) => s + p[a], 0) / points.length) as Vec;
}
