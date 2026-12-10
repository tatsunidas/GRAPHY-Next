/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 画面のレイから患者座標の点を拾う（目印と 3D 計測で共用）。 */
import { geomFromImageData } from "../viewer/labelVolume";
import type { VtkRenderMode, VtkVolumeView } from "../viewer/vtkVolumeView";
import { pickVolumeExtreme, pickVolumeSurface, type Ray } from "./measure3d";
import { rayToPatient, rigidInverse, type Transform } from "./pointPick";
import { pickSurfacePoint, surfaceTransformOf } from "./scene3d";
import { makeActorTransform } from "./volumeCut";
import { pickVisibleDepth, type ClipPlane } from "./volumePick";

type V3 = [number, number, number];

/** 物体とボリュームの回転がこれ以上違えば、点がクリックした所に出ないので拾わない（mm）。 */
const SAME_ROTATION_MM = 0.01;

const sameTransform = (a: Transform, b: Transform) =>
  ([[0, 0, 0], [100, 0, 0], [0, 100, 0]] as V3[]).every((p) => {
    const x = a(p);
    const y = b(p);
    return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]) < SAME_ROTATION_MM;
  });

/** 患者座標 → 画面の世界座標（「物体を回す」の回転）。 */
export function volumeTransformOf(view: VtkVolumeView): Transform {
  return makeActorTransform(view.getSceneParts().renderer?.getVolumes?.()?.[0]);
}

/** world のクリップ面を患者座標へ。 */
export function planesToPatient(planes: readonly ClipPlane[], forward: Transform): ClipPlane[] {
  const inv = rigidInverse(forward);
  return planes.map((p) => {
    const origin = inv(p.origin);
    const tip = inv([p.origin[0] + p.normal[0], p.origin[1] + p.normal[1], p.origin[2] + p.normal[2]]);
    return { origin, normal: [tip[0] - origin[0], tip[1] - origin[1], tip[2] - origin[2]] };
  });
}

/**
 * 物体の表面があればそれを、無ければボリュームを拾う。戻り値は患者座標。
 * `"rotated"` は、回転の後に足した物体に当たった（ボリュームと向きが合っていない）。
 */
export function pickPatientPoint(view: VtkVolumeView, worldRay: Ray, mode: VtkRenderMode, ignoreObjectIds: readonly (string | null)[] = []): V3 | "rotated" | null {
  const forward = volumeTransformOf(view);
  const surface = pickSurfacePoint(worldRay, ignoreObjectIds);
  if (surface) {
    const own = surfaceTransformOf(surface.objectId);
    return sameTransform(own, forward) ? rigidInverse(own)(surface.point) : "rotated";
  }
  // Surface モードはボリュームを描かない。見えていないものを拾わない。
  if (mode === "SURFACE") return null;
  try {
    const img = view.getSceneParts().imageData;
    const geom = geomFromImageData(img);
    const scalars = img?.getPointData?.().getScalars();
    const data = scalars?.getData() as ArrayLike<number> | undefined;
    const range = scalars?.getRange?.() as [number, number] | undefined;
    if (!geom || !data || !range) return null;
    const ray = rayToPatient(worldRay, forward);
    const state = view.getPickState();
    const clip = { extent: state.clipExtent, planes: planesToPatient(view.getClipPlanes(), forward) };
    // 合成表示は見えている深さ、MIP・MinIP は画面に出ている最大値・最小値の点、断面の表示は最初の不透明な点を拾う
    if (mode === "VR") return pickVisibleDepth(ray, data, geom, range, state.model, clip);
    if (mode === "MIP" || mode === "MINIP") return pickVolumeExtreme(ray, data, geom, mode === "MIP" ? "max" : "min", clip);
    return pickVolumeSurface(ray, data, geom, range, view.getLut256(), 0.15, clip);
  } catch {
    return null;
  }
}
