/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 3D シーンコントローラ（`fw/3d-viewer-design.md` §5.4, §8）。
 *
 * pure VTK.js の描画レンダラ（`vtkVolumeView` 内部の `vtkRenderer`）に、メッシュ / 3D ROI の
 * `vtkActor` を addActor して重畳する。ボリューム表示と**同一 LPS mm シーン**に共存させ、深度・カメラを共有。
 * 重い vtk データ（`vtkPolyData` / `LabelVolume` / `vtkActor`）はここで非リアクティブに保持し、
 * 軽量メタは `scene3dStore.ts`（React 購読）に反映する。
 */
import { validateMesh } from "../viewer/meshRepair";
import vtkPlane from "@kitware/vtk.js/Common/DataModel/Plane";
import vtkRenderer from "@kitware/vtk.js/Rendering/Core/Renderer";
import {
  type LabelVolume,
  type VolumeGeom,
  countForeground,
  voxelToWorld,
} from "../viewer/labelVolume";
import {
  makeSurfaceActor,
  updateActorAppearance,
  WIREFRAME_LINE_WIDTH_CSS_PX,
  measureMesh,
  getMeshArrays,
  type MeshActor,
} from "../viewer/mesh3d";
import { labelVolumeToSlabSurface, meshToLabelVolume } from "../viewer/roiMesh";
import { slabRanges } from "../viewer/slabMesh";
import { labelVolumeMeshVolume } from "../viewer/depthVolume";
import type { DepthSource, SliceLayoutKind } from "../viewer/sliceGeometry";
import { Centerline3D } from "../viewer/centerline";
import { extractCenterlineGraph, graphSummary, type CenterlineGraph } from "../viewer/centerlineGraph";
import vtkPolyData from "@kitware/vtk.js/Common/DataModel/PolyData";
import vtkTubeFilter from "@kitware/vtk.js/Filters/General/TubeFilter";
import vtkDataArray from "@kitware/vtk.js/Common/Core/DataArray";
import { resampleColorsNearest, valuesToRgb } from "./vesselColorMap";
import type { PluginLinesInfo, PluginValuesInfo } from "./scene3dStore";
import { autoRange, countFinite, isUsableRange, sampleSurfaceValues, type SurfaceValueSource } from "./surfaceValues";
import { activateTubeColors, TUBE_COLOR_ARRAY } from "./tubeColors";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
import vtkClipClosedSurface from "@kitware/vtk.js/Filters/General/ClipClosedSurface";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
import vtkAppendPolyData from "@kitware/vtk.js/Filters/General/AppendPolyData";
import {
  addSceneObject,
  getSceneObject,
  nextSceneId,
  removeSceneObject,
  updateSceneObject,
  clearSceneObjects,
  getSceneObjects,
  type SceneObject,
  type SceneObjectSource,
  type SceneRepresentation,
} from "./scene3dStore";
import { record, clearUndo } from "./undoStore";
import {
  makeActorTransform,
  makeLassoTest,
  type CutMode,
  type Projector,
} from "./volumeCut";
import { rayTriangleIntersect, type Ray } from "./measure3d";
import {
  addMeasurement,
  removeMeasurement,
  clearMeasurements,
  getMeasurements,
  nextMeasureId,
  measurePhase,
  updateMeasurement,
  type Measurement3D,
} from "./measureStore";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
type V3 = [number, number, number];

const PALETTE: V3[] = [
  [0.9, 0.4, 0.4],
  [0.4, 0.75, 0.95],
  [0.55, 0.85, 0.45],
  [0.95, 0.8, 0.35],
  [0.75, 0.55, 0.9],
  [0.4, 0.85, 0.8],
  [0.95, 0.6, 0.35],
  [0.85, 0.55, 0.7],
];

interface SceneData {
  polydata?: Any; // 表示メッシュ（ROI は表面メッシュ, 中心線はチューブ）
  labelVolume?: LabelVolume; // ROI のマスク本体
  centerline?: Centerline3D; // 中心線
  ma?: MeshActor;
  /** プラグインが渡した頂点ごとの値（基準メッシュ `polydata` の頂点順）。 */
  externalValues?: Float32Array;
}

let renderer: Any = null;
let renderFn: (() => void) | null = null;

// ── 線の束の描き方 ─────────────────────────────────────────────
// MIP・MinIP・スラブの投影像は、画素ごとに奥行きが 1 つに決まらない（光線上の最大・最小）ので、
// 線の前後関係は投影像とは定義できない。線は別のレイヤ（layer 1）に画像の上へ重ねて描く（線どうしの前後は保つ）。
// スラブでは、スラブの厚み（焦点を中心に ±厚み/2）の外の線を切り、投影に入っている範囲と線の範囲を一致させる。
// VR・Ortho・Surface は奥行きが定義できるので、従来どおり同じレンダラで深度つきに描く。
export type LinesProjection = { kind: "depth" } | { kind: "overlay" } | { kind: "slab"; thicknessMm: number };
let linesProjection: LinesProjection = { kind: "depth" };
let overlayRenderer: Any = null;
let overlayCamSub: { unsubscribe?: () => void } | null = null;

function ensureOverlayRenderer(): Any {
  if (overlayRenderer || !renderer) return overlayRenderer;
  const rw: Any = renderer.getRenderWindow?.();
  if (!rw) return null;
  const layer: Any = vtkRenderer.newInstance();
  if (rw.getNumberOfLayers() < 2) rw.setNumberOfLayers(2);
  layer.setLayer(1);
  layer.setInteractive(false);
  layer.setActiveCamera(renderer.getActiveCamera());
  rw.addRenderer(layer);
  overlayRenderer = layer;
  return layer;
}

function dropOverlayRenderer(): void {
  try {
    overlayCamSub?.unsubscribe?.();
  } catch {
    /* ignore */
  }
  overlayCamSub = null;
  if (!overlayRenderer) return;
  try {
    renderer?.getRenderWindow?.()?.removeRenderer(overlayRenderer);
    overlayRenderer.delete?.();
  } catch {
    /* ignore */
  }
  overlayRenderer = null;
}

/** 線の束のアクターを置くレンダラ（重ね描きのときだけ layer 1）。 */
function linesTargetRenderer(): Any {
  return linesProjection.kind === "depth" ? renderer : ensureOverlayRenderer() ?? renderer;
}

/** スラブの範囲の外を切る 2 枚の面（焦点を通る視線方向の法線）。向いている側が残る。 */
export function slabClipPlanes(focal: readonly number[], dop: readonly number[], thicknessMm: number): { origin: V3; normal: V3 }[] {
  const l = Math.hypot(dop[0], dop[1], dop[2]) || 1;
  const n: V3 = [dop[0] / l, dop[1] / l, dop[2] / l];
  const h = thicknessMm / 2;
  return [
    { origin: [focal[0] - n[0] * h, focal[1] - n[1] * h, focal[2] - n[2] * h], normal: n },
    { origin: [focal[0] + n[0] * h, focal[1] + n[1] * h, focal[2] + n[2] * h], normal: [0 - n[0] + 0, 0 - n[1] + 0, 0 - n[2] + 0] },
  ];
}

/**
 * 線の束の GPU クリップ面を付け直す。スラブ中はスラブの 2 枚。物体の表示が「埋め込み」で、クリップが効いていて、
 * Ortho 中でなければ、ボリュームと同じクリップ箱・クリップ面（`computeClipPlanes`）でも切る。
 * 線は閉じた面でない（ふたが要らない）ので、閉じた面の切断（`vtkClipClosedSurface`）ではなく GPU の面で切る。
 * Ortho 中の埋め込みは薄いスラブになり、線がほぼ消えるので切らない。
 */
function applyLinesClip(id: string): void {
  const mapper: Any = dataById.get(id)?.ma?.mapper;
  if (!mapper) return;
  try {
    mapper.removeAllClippingPlanes?.();
    if (linesProjection.kind === "slab" && renderer) {
      const cam: Any = renderer.getActiveCamera();
      for (const pl of slabClipPlanes(cam.getFocalPoint(), cam.getDirectionOfProjection(), linesProjection.thicknessMm)) {
        const p: Any = vtkPlane.newInstance();
        p.setOrigin(pl.origin);
        p.setNormal(pl.normal);
        mapper.addClippingPlane(p);
      }
    }
    if (getSceneObject(id)?.displayMode === "embedded" && !orthoActive && embeddedClipEngaged()) {
      for (const p of computeClipPlanes()) mapper.addClippingPlane(p);
    }
  } catch {
    /* ignore */
  }
}

function placeLinesActors(): void {
  if (!renderer) return;
  const target = linesTargetRenderer();
  for (const [id, d] of dataById) {
    if (getSceneObject(id)?.kind !== "lines" || !d.ma) continue;
    try {
      renderer.removeActor(d.ma.actor);
      overlayRenderer?.removeActor(d.ma.actor);
      target.addActor(d.ma.actor);
    } catch {
      /* ignore */
    }
    applyLinesClip(id);
  }
}

/** 線の束の描き方を切り替える（MIP・MinIP → overlay、スラブ → slab、それ以外 → depth）。同じ指定なら何もしない。 */
export function setLinesProjection(next: LinesProjection): void {
  const same = linesProjection.kind === next.kind && (next.kind !== "slab" || (linesProjection as { thicknessMm: number }).thicknessMm === next.thicknessMm);
  if (same) return;
  linesProjection = next;
  if (!renderer) return;
  placeLinesActors();
  try {
    overlayCamSub?.unsubscribe?.();
  } catch {
    /* ignore */
  }
  overlayCamSub = null;
  if (next.kind === "slab") {
    // スラブ面はカメラに固定なので、回転・移動のたびに切る面を付け直す。
    overlayCamSub = renderer.getActiveCamera().onModified?.(() => {
      for (const [id, d] of dataById) if (getSceneObject(id)?.kind === "lines" && d.ma) applyLinesClip(id);
    }) ?? null;
  }
  if (next.kind === "depth") dropOverlayRenderer();
  render();
}

/** dev・検査用: 線の束の描き方と、線のアクターがどのレンダラにあるか。 */
export function readLinesProjectionState(): { projection: LinesProjection; overlayLayer: boolean; actorsInOverlay: number; actorsInBase: number; clipPlanes: number[]; displayModes: string[]; pointsInSlab: number | null; pointsTotal: number } {
  let inOverlay = 0;
  let inBase = 0;
  const clipPlanes: number[] = [];
  const displayModes: string[] = [];
  let pointsTotal = 0;
  let pointsInSlab: number | null = null;
  const cam: Any = renderer?.getActiveCamera?.();
  for (const [id, d] of dataById) {
    if (getSceneObject(id)?.kind !== "lines" || !d.ma) continue;
    if (linesProjection.kind === "slab" && cam && d.polydata) {
      // 検査用: スラブの範囲（焦点を中心に視線方向へ ±厚み/2）の中にある点の数を、面の式とは別に数える。
      const pts = d.polydata.getPoints().getData() as Float32Array;
      const f = cam.getFocalPoint() as number[];
      const v = cam.getDirectionOfProjection() as number[];
      const l = Math.hypot(v[0], v[1], v[2]) || 1;
      const h = linesProjection.thicknessMm / 2;
      let n = 0;
      for (let i = 0; i < pts.length; i += 3) {
        const t = ((pts[i] - f[0]) * v[0] + (pts[i + 1] - f[1]) * v[1] + (pts[i + 2] - f[2]) * v[2]) / l;
        if (Math.abs(t) <= h) n++;
      }
      pointsInSlab = (pointsInSlab ?? 0) + n;
    }
    pointsTotal += (d.polydata?.getPoints().getNumberOfPoints() as number | undefined) ?? 0;
    if (overlayRenderer?.getActors?.().includes(d.ma.actor)) inOverlay++;
    else if (renderer?.getActors?.().includes(d.ma.actor)) inBase++;
    clipPlanes.push(d.ma.mapper.getClippingPlanes?.().length ?? 0);
    displayModes.push(getSceneObject(id)?.displayMode ?? "float");
  }
  return { projection: linesProjection, overlayLayer: !!overlayRenderer, actorsInOverlay: inOverlay, actorsInBase: inBase, clipPlanes, displayModes, pointsInSlab, pointsTotal };
}
const dataById = new Map<string, SceneData>();
let colorSeq = 0;

// ── クリップ箱の共有状態（埋め込み表示のため）──────────────────
// ボリューム側（`vtkVolumeView`）のクリップ箱（index extent）と幾何を保持し、
// 「埋め込み(embedded)」オブジェクトの mapper に同じ範囲のクリップ平面を付ける。
let clipGeom: VolumeGeom | null = null;
let clipExtent: number[] | null = null; // [i0,i1,j0,j1,k0,k1]（index）
/** プラグインが指定した任意のクリップ面（患者 LPS mm）。法線の向く側を残す。ボリュームと同じ面で埋め込み表示のメッシュを切る。 */
let pluginClipPlanes: { origin: V3; normal: V3 }[] = [];
let fullExtent: number[] | null = null;

// ── Ortho（3直交スライス）表示中の共有状態（埋め込み表示のため）────────
// Ortho モードでは embedded オブジェクトを「クリップ箱」ではなく現在の3直交スライス位置で
// カットし、断面がスライス面ちょうどに揃って見えるようにする（旧 GRAPHY uIsEmbedded 相当）。
let orthoActive = false;
let orthoSliceIdx: [number, number, number] | null = null; // I/J/K（voxel index）

/** レンダラ（`vtkVolumeView.getSceneParts()`）を接続する。 */
export function attachSceneRenderer(parts: {
  renderer: Any;
  render: () => void;
}): void {
  renderer = parts.renderer;
  renderFn = parts.render;
  // 接続時、既存オブジェクトのアクターを（あれば）付け直す。
  for (const [id, d] of dataById) {
    if (d.ma && renderer) {
      try {
        (getSceneObject(id)?.kind === "lines" ? linesTargetRenderer() : renderer).addActor(d.ma.actor);
      } catch {
        /* ignore */
      }
    }
  }
  renderFn?.();
}

/** レンダラを切り離し、全シーンを破棄する（ビューアのアンマウント時）。 */
export function resetScene(): void {
  for (const t of clipRecomputeTimers.values()) clearTimeout(t);
  clipRecomputeTimers.clear();
  for (const [, d] of dataById) {
    disposeData(d);
  }
  dataById.clear();
  clearSceneObjects();
  clearMeasurements();
  clearUndo();
  dropOverlayRenderer();
  linesProjection = { kind: "depth" };
  renderer = null;
  renderFn = null;
  colorSeq = 0;
  clipGeom = null;
  clipExtent = null;
  pluginClipPlanes = [];
  fullExtent = null;
  orthoActive = false;
  orthoSliceIdx = null;
  valueSourceFn = null;
}

/** クリップ箱の幾何（表示ボリュームの実空間幾何）を設定する（埋め込み表示の基準）。 */
export function setClipContext(geom: VolumeGeom | null): void {
  clipGeom = geom;
  fullExtent = geom
    ? [0, geom.dims[0] - 1, 0, geom.dims[1] - 1, 0, geom.dims[2] - 1]
    : null;
}

/**
 * ボリューム側のクリップ箱（index extent）が変化したら呼ぶ。
 * 埋め込み(embedded)オブジェクトの mapper にクリップ平面を張り直す。
 */
export function updateClip(extent: number[] | null): void {
  clipExtent = extent && extent.length === 6 ? extent.slice() : null;
  for (const [id] of dataById) applyObjectClip(id);
  render();
}

/**
 * プラグインが指定した任意のクリップ面を設定する（`[]` で解除）。埋め込み（embedded）オブジェクトは、
 * クリップ箱の面に加えてこの面でも切れる（ボリュームの `setClipPlanes` と同じ面・同じ向き）。
 */
export function setPluginClipPlanes(planes: readonly { origin: V3; normal: V3 }[]): void {
  pluginClipPlanes = planes.map((p) => ({ origin: [...p.origin] as V3, normal: [...p.normal] as V3 }));
  for (const [id] of dataById) applyObjectClip(id);
  render();
}

/**
 * Ortho（3直交スライス）表示の有効/現在位置（I/J/K, voxel index）を通知する。
 * モード切替（VR⇔ORTHO）・スライス位置スライダ操作のたびに呼ぶ。embedded オブジェクトは
 * Ortho 表示中はクリップ箱ではなくこのスライス位置でカットされる（`buildOrthoEmbeddedGeometry`）。
 */
export function setOrthoSlice(active: boolean, idx: [number, number, number] | null): void {
  orthoActive = active;
  orthoSliceIdx = active ? idx : null;
  for (const [id] of dataById) applyObjectClip(id);
  render();
}

/** クリップが実効的に効いているか（全域より内側に縮んでいるか）。 */
function isClipActive(): boolean {
  if (!clipExtent || !fullExtent) return false;
  for (let a = 0; a < 3; a++) {
    if (clipExtent[a * 2] > fullExtent[a * 2] + 1e-6) return true;
    if (clipExtent[a * 2 + 1] < fullExtent[a * 2 + 1] - 1e-6) return true;
  }
  return false;
}

/** クリップ箱（index extent + geom）から 6 枚の world 空間クリップ平面を作る。 */
function computeClipPlanes(): Any[] {
  const extra: Any[] = pluginClipPlanes.map((p) => {
    const pl: Any = vtkPlane.newInstance();
    pl.setOrigin(p.origin[0], p.origin[1], p.origin[2]);
    pl.setNormal(p.normal[0], p.normal[1], p.normal[2]);
    return pl;
  });
  if (!clipExtent || !clipGeom) return extra;
  const g = clipGeom;
  const d = g.direction;
  const xAxis: V3 = [d[0], d[3], d[6]]; // +i 方向（world 単位）
  const yAxis: V3 = [d[1], d[4], d[7]]; // +j
  const zAxis: V3 = [d[2], d[5], d[8]]; // +k
  const [i0, i1, j0, j1, k0, k1] = clipExtent;
  const neg = (v: V3): V3 => [-v[0], -v[1], -v[2]];
  const plane = (origin: V3, normal: V3): Any => {
    const p: Any = vtkPlane.newInstance();
    p.setOrigin(origin[0], origin[1], origin[2]);
    p.setNormal(normal[0], normal[1], normal[2]);
    return p;
  };
  return [
    plane(voxelToWorld(g, i0, 0, 0), xAxis), // i>=i0 を残す
    plane(voxelToWorld(g, i1, 0, 0), neg(xAxis)), // i<=i1
    plane(voxelToWorld(g, 0, j0, 0), yAxis),
    plane(voxelToWorld(g, 0, j1, 0), neg(yAxis)),
    plane(voxelToWorld(g, 0, 0, k0), zAxis),
    plane(voxelToWorld(g, 0, 0, k1), neg(zAxis)),
    ...extra,
  ];
}

/** Ortho 断面クリップの薄いスラブの半厚み（voxel index 単位）。断面が面ちょうどに見える程度に薄く。 */
const ORTHO_SLAB_HALF_THICKNESS = 0.75;

/**
 * 現在の Ortho 直交スライス位置（1軸分, voxel index）を挟む薄いスラブ（2枚のクリップ平面）を作る。
 * 8分区画カット（1軸1枚）だと厚い塊が残って「浮いて」見えるため、各軸ごとに面のごく近傍だけを
 * 残す薄いスラブを3軸それぞれで作り、後で合成する（`buildOrthoEmbeddedGeometry`）。
 */
function computeOrthoAxisSlabPlanes(axis: 0 | 1 | 2, sliceIdx: number): Any[] {
  if (!clipGeom) return [];
  const g = clipGeom;
  const d = g.direction;
  const axisDir: V3 =
    axis === 0 ? [d[0], d[3], d[6]] : axis === 1 ? [d[1], d[4], d[7]] : [d[2], d[5], d[8]];
  const neg = (v: V3): V3 => [-v[0], -v[1], -v[2]];
  const plane = (origin: V3, normal: V3): Any => {
    const p: Any = vtkPlane.newInstance();
    p.setOrigin(origin[0], origin[1], origin[2]);
    p.setNormal(normal[0], normal[1], normal[2]);
    return p;
  };
  const lo = sliceIdx - ORTHO_SLAB_HALF_THICKNESS;
  const hi = sliceIdx + ORTHO_SLAB_HALF_THICKNESS;
  const at = (v: number): V3 =>
    axis === 0 ? voxelToWorld(g, v, 0, 0) : axis === 1 ? voxelToWorld(g, 0, v, 0) : voxelToWorld(g, 0, 0, v);
  return [plane(at(lo), axisDir), plane(at(hi), neg(axisDir))];
}

/**
 * embedded オブジェクトの元ジオメトリを、現在の Ortho 3直交スライス位置それぞれの薄いスラブで
 * クリップし、3軸分の断面片を1つのポリゴンに合成する。各軸の境界が現在のスライス面ちょうどに
 * 一致する薄い断面になるため、クリップ箱ベースの塊状カット（浮いて見える）と違い、
 * 多断面表示に重ねて表示されているように見える。
 */
function buildOrthoEmbeddedGeometry(polydata: Any): Any | null {
  if (!orthoSliceIdx || !clipGeom) return null;
  const append: Any = vtkAppendPolyData.newInstance();
  let any = false;
  orthoSliceIdx.forEach((sliceIdx, axis) => {
    const planes = computeOrthoAxisSlabPlanes(axis as 0 | 1 | 2, sliceIdx);
    if (!planes.length) return;
    try {
      const clip: Any = vtkClipClosedSurface.newInstance({ clippingPlanes: planes });
      clip.setInputData(polydata);
      const out = clip.getOutputData();
      if (out && out.getNumberOfPoints() > 0) {
        append.addInputData(out);
        any = true;
      }
    } catch {
      /* この軸の断面はスキップ */
    }
  });
  if (!any) return null;
  return append.getOutputData();
}

/** `applyObjectClip` の重い実ジオメトリ再計算を間引くための保留タイマー（オブジェクト単位）。 */
const clipRecomputeTimers = new Map<string, ReturnType<typeof setTimeout>>();
/** クリップ箱をドラッグ中、連打される `updateClip` のたびに再三角形化しないための間引き時間（ms）。 */
const CLIP_RECOMPUTE_DEBOUNCE_MS = 150;

function cancelClipRecompute(id: string): void {
  const t = clipRecomputeTimers.get(id);
  if (t) {
    clearTimeout(t);
    clipRecomputeTimers.delete(id);
  }
}

/** embedded カットが今効くべきか（Ortho 表示中はスライス位置基準、それ以外はクリップ箱基準）。 */
function embeddedClipEngaged(): boolean {
  return orthoActive ? orthoSliceIdx != null : isClipActive() || pluginClipPlanes.length > 0;
}

/**
 * オブジェクトの mapper に、表示モード＋現在のクリップ状態に応じて実ジオメトリのクリップを適用/解除。
 * `mapper.addClippingPlane`（GPU シェーダクリップ）は断面が塗り潰されず不自然なため、
 * `vtkClipClosedSurface` で実際にポリゴンを切断＋断面をキャップした新ジオメトリを生成して差し替える。
 * 常に元ジオメトリ（`d.polydata`）から再計算するため、クリップ箱の操作を何度繰り返しても破綻しない。
 * Ortho 表示中はクリップ箱ではなく現在の3直交スライス位置の薄いスラブ断面（`buildOrthoEmbeddedGeometry`）
 * でカットし、断面がスライス面ちょうどに重なって見えるようにする（塊状カットだと浮いて見えるため）。
 *
 * `vtkClipClosedSurface` は三角形数に比例して重く、クリップ箱のドラッグ中は `updateClip` が
 * マウス移動のたびに全 embedded オブジェクトへ発火する（→ 毎フレーム再三角形化で操作が重くなる）。
 * そのためドラッグ中は再計算を `CLIP_RECOMPUTE_DEBOUNCE_MS` だけ遅延させ、ドラッグが落ち着いてから
 * 一度だけ実行する（float への切替やクリップ解除は即時反映——重い処理ではないため）。
 */
function applyObjectClip(id: string): void {
  const d = dataById.get(id);
  const obj = getSceneObject(id);
  const mapper = d?.ma?.mapper;
  if (!mapper || !d?.polydata) return;
  cancelClipRecompute(id);
  // 線の束は閉じた面でないので、面の切断（ふた付き）ではなく GPU のクリップ面で切る。
  if (obj?.kind === "lines") {
    applyLinesClip(id);
    return;
  }

  if (!(obj?.displayMode === "embedded" && embeddedClipEngaged())) {
    try {
      mapper.setInputData(d.polydata);
      paintIfValueObject(id, d.polydata);
    } catch {
      /* ignore */
    }
    return;
  }

  const timer = setTimeout(() => {
    clipRecomputeTimers.delete(id);
    const dd = dataById.get(id);
    const oo = getSceneObject(id);
    const mm = dd?.ma?.mapper;
    if (!mm || !dd?.polydata) return;
    if (!(oo?.displayMode === "embedded" && embeddedClipEngaged())) return; // 待機中に状態が変わっていれば何もしない
    try {
      if (orthoActive) {
        const merged = buildOrthoEmbeddedGeometry(dd.polydata);
        const out = merged ?? vtkPolyData.newInstance();
        mm.setInputData(out);
        paintIfValueObject(id, out);
      } else {
        const clip: Any = vtkClipClosedSurface.newInstance({
          clippingPlanes: computeClipPlanes(),
        });
        clip.setInputData(dd.polydata);
        const out = clip.getOutputData();
        mm.setInputData(out);
        paintIfValueObject(id, out);
      }
    } catch {
      mm.setInputData(dd.polydata);
      paintIfValueObject(id, dd.polydata);
    }
    render();
  }, CLIP_RECOMPUTE_DEBOUNCE_MS);
  clipRecomputeTimers.set(id, timer);
}

function disposeData(d: SceneData): void {
  try {
    if (d.ma && renderer) renderer.removeActor(d.ma.actor);
    overlayRenderer?.removeActor?.(d.ma?.actor);
  } catch {
    /* ignore */
  }
  try {
    d.ma?.actor?.delete?.();
    d.ma?.mapper?.delete?.();
  } catch {
    /* ignore */
  }
}

function render(): void {
  renderFn?.();
}

function nextColor(preferred?: V3): V3 {
  if (preferred) return preferred;
  return PALETTE[colorSeq++ % PALETTE.length];
}

// ── attach/detach（Undo/Redo で再利用。アクターは delete せず保持）──────
function attachObjectInternal(id: string, obj: SceneObject, data: SceneData): void {
  dataById.set(id, data);
  if (renderer && data.ma) {
    try {
      (obj.kind === "lines" ? linesTargetRenderer() : renderer).addActor(data.ma.actor);
      if (obj.kind === "lines") applyLinesClip(id);
    } catch {
      /* ignore */
    }
  }
  addSceneObject(obj);
  applyObjectClip(id);
  render();
}
function detachObjectInternal(id: string): void {
  cancelClipRecompute(id);
  const d = dataById.get(id);
  if (d?.ma && renderer) {
    try {
      renderer.removeActor(d.ma.actor);
      overlayRenderer?.removeActor(d.ma.actor);
    } catch {
      /* ignore */
    }
  }
  dataById.delete(id);
  removeSceneObject(id);
  render();
}

// ── 外観適用（記録なし。undo/redo から呼ぶ内部関数）──────────────
function applyColorInternal(id: string, color: V3): void {
  const d = dataById.get(id);
  if (d?.ma) updateActorAppearance(d.ma, { color });
  updateSceneObject(id, { color });
  render();
}
function applyOpacityInternal(id: string, opacity: number): void {
  const d = dataById.get(id);
  if (d?.ma) updateActorAppearance(d.ma, { opacity });
  updateSceneObject(id, { opacity });
  render();
}
function applyVisibleInternal(id: string, visible: boolean): void {
  const d = dataById.get(id);
  if (d?.ma) updateActorAppearance(d.ma, { visible });
  updateSceneObject(id, { visible });
  render();
}
function applyRepresentationInternal(id: string, representation: SceneRepresentation): void {
  const d = dataById.get(id);
  if (d?.ma) updateActorAppearance(d.ma, { representation });
  updateSceneObject(id, { representation });
  render();
}
function applyDisplayModeInternal(id: string, mode: "float" | "embedded"): void {
  updateSceneObject(id, { displayMode: mode });
  applyObjectClip(id);
  render();
}

export interface AddOptions {
  name?: string;
  color?: V3;
  opacity?: number;
  /**
   * ROI の体積（mm³）を 2D 側で求めた値で上書きする（2D から取り込んだ ROI。2D の Σ³ と同じ値になる）。
   * 省略すると、この体積の奥行き（{@link setVolumeDepth}）から元のスライスの角柱で求める。
   */
  volumeOverride?: { volumeMm3?: number; depthSource?: DepthSource };
  /** 取り込み元への参照（`SceneObject.source`）。 */
  source?: SceneObjectSource;
  /**
   * 閉じた面かを、呼び出し側が先に求めていれば渡す（渡すと、ここで全三角形を調べ直さない。
   * 数百万三角形では主スレッドが数十秒止まる）。省略すると `validateMesh` で調べる。
   */
  closed?: boolean;
  /**
   * 中心線を**点ごとの色**で描く（RGB 0..255・3 成分・近位→遠位）。A7 の解析値の可視化用。
   *
   * <p>点数は中心線の制御点数と一致していなくてよい——表示は 1mm 間隔で貼り直すので、
   * こちらで**最近傍**に合わせる（`vesselColorMap.resampleColorsNearest`）。
   * 省略時は従来どおり単色（`color`）。
   */
  pointColors?: Uint8Array;
}

/** 表示中の体積の奥行き（`fw/slice-depth-policy.md`）。ROI の体積を元のスライスの角柱で求めるのに使う。 */
export interface VolumeDepthContext {
  /** 奥行きの順の元スライスが当たる格子の面。無ければ全面を等幅で扱う。 */
  gridIndexOf?: number[];
  widths: number[];
  /** 元スライスの奥行きの位置（mm、先頭を 0）。表示メッシュの層の範囲に使う。 */
  positions?: number[];
  /** 体積の格子の層の数。ROI の格子がこれと同じときだけ、元スライスの範囲で描く。 */
  gridCount?: number;
  source: DepthSource;
  kind: SliceLayoutKind;
}
let volumeDepth: VolumeDepthContext | null = null;
export function setVolumeDepth(c: VolumeDepthContext | null): void {
  volumeDepth = c;
}

// ── 表面の値の色分け（画像の値を頂点ごとに貼る）────────────────────
// 値の元は表示中のボリューム。色は**いま mapper に渡す polydata の頂点**から標本化し直して貼る（位置の関数なので、
// クリップ後の切り口の頂点・なめらか表示で作り直した頂点にも、点データの受け渡しに頼らず正しく乗る）。
export const SURFACE_VALUE_COLORS = "SurfaceValueColors";
let valueSourceFn: (() => SurfaceValueSource | null) | null = null;

/** 値の供給元（表示中のボリューム）を設定する。窓を閉じる・ボリュームが無いときは null。呼ぶたびに最新の値と単位を返す関数を渡す。 */
export function setSurfaceValueSource(fn: (() => SurfaceValueSource | null) | null): void {
  valueSourceFn = fn;
}

/** 画像の値を貼れるか（供給元があり、この物体がメッシュを持つ ROI・メッシュ）。 */
export function canApplySurfaceValues(id: string): boolean {
  const k = getSceneObject(id)?.kind;
  return (k === "roi" || k === "mesh") && !!dataById.get(id)?.polydata && !!valueSourceFn?.();
}

/** プラグインが渡した頂点ごとの値を貼れるか（値が基準メッシュの頂点数と合っている）。 */
export function canApplyPluginValues(id: string): boolean {
  const d = dataById.get(id);
  const pts = d?.polydata ? polyPoints(d.polydata) : null;
  return !!d?.externalValues && !!pts && d.externalValues.length === pts.length / 3 && !!getSceneObject(id)?.pluginValues;
}

type ValuesWant = { auto: boolean; range?: [number, number]; source?: "image" | "plugin" };

/** 頂点ごとの値（NaN＝値なし）と単位。出どころが取れなければ null。 */
function valuesFor(id: string, pts: Float32Array, source: "image" | "plugin"): { vals: Float32Array; unit: string } | null {
  if (source === "plugin") {
    const ev = dataById.get(id)?.externalValues;
    const info = getSceneObject(id)?.pluginValues;
    // 頂点数が合わない（クリップの切り口など）なら貼らない。補間も推測もしない。
    return ev && info && ev.length === pts.length / 3 ? { vals: ev, unit: info.unit } : null;
  }
  const src = valueSourceFn?.();
  return src ? { vals: sampleSurfaceValues(pts, src), unit: src.unit } : null;
}

function polyPoints(pd: Any): Float32Array | null {
  const arr = pd?.getPoints?.()?.getData?.();
  return arr && arr.length >= 3 ? (arr as Float32Array) : null;
}

/** mapper に渡す polydata へ色を貼り（または単色へ戻し）、mapper を切り替える。供給元が無くなっていたら false。 */
function paintSurfaceValues(id: string, pd: Any): boolean {
  const d = dataById.get(id);
  const sv = getSceneObject(id)?.surfaceValues;
  const mapper = d?.ma?.mapper;
  if (!mapper) return false;
  if (!sv) {
    mapper.setScalarVisibility(false);
    return true;
  }
  const pts = polyPoints(pd);
  const v = pts ? valuesFor(id, pts, sv.source ?? "image") : null;
  if (!v) return false;
  const rgb = valuesToRgb(v.vals, sv.range);
  pd.getPointData().setScalars(
    vtkDataArray.newInstance({ name: SURFACE_VALUE_COLORS, numberOfComponents: 3, values: rgb }),
  );
  mapper.setScalarVisibility(true);
  mapper.setColorModeToDirectScalars?.();
  mapper.setScalarModeToUsePointData?.();
  return true;
}

/** ROI・メッシュだけ、mapper に渡す polydata へ値の色（または単色）を反映する（中心線の点ごとの色には触れない）。 */
function paintIfValueObject(id: string, pd: Any): void {
  const k = getSceneObject(id)?.kind;
  if (k !== "roi" && k !== "mesh") return;
  if (!paintSurfaceValues(id, pd)) {
    // 供給元が無くなった・点が取れない: 古い色を残さず単色へ戻す。
    dataById.get(id)?.ma?.mapper.setScalarVisibility(false);
    if (getSceneObject(id)?.surfaceValues) updateSceneObject(id, { surfaceValues: undefined });
  }
}

/**
 * 値の色分けの状態を（再）計算する。基準メッシュ（`d.polydata`）を標本化して、頂点数・値が取れた数・自動の範囲を求め、
 * 色は {@link applyObjectClip} がその時に mapper へ渡す polydata へ貼る。
 * 供給元が無い・値が 1 つも取れない・範囲が退化のとき、色分けを外して false（黙って古い色を残さない）。
 */
function refreshSurfaceValuesInternal(id: string, want: ValuesWant | null): boolean {
  const d = dataById.get(id);
  if (!d?.ma) return false;
  const off = (): false => {
    updateSceneObject(id, { surfaceValues: undefined });
    applyObjectClip(id);
    render();
    return false;
  };
  if (!want) return off();
  const pts = d.polydata ? polyPoints(d.polydata) : null;
  const source = want.source ?? "image";
  const v = pts ? valuesFor(id, pts, source) : null;
  if (!v) return off();
  const vals = v.vals;
  const range = want.auto ? autoRange(vals) : want.range && isUsableRange(want.range) ? want.range : null;
  if (!range) return off();
  updateSceneObject(id, {
    surfaceValues: {
      source,
      unit: v.unit,
      range: [range[0], range[1]],
      auto: want.auto,
      count: vals.length,
      finiteCount: countFinite(vals),
    },
  });
  applyObjectClip(id);
  render();
  return true;
}

/** メッシュが作り直された後: 値の色分け中なら再標本化（頂点数・自動の範囲も取り直す）、そうでなければ通常のクリップ反映。 */
function refreshOrClip(id: string): void {
  const sv = getSceneObject(id)?.surfaceValues;
  if (sv) refreshSurfaceValuesInternal(id, wantOf(sv));
  else applyObjectClip(id);
}

function wantOf(sv: SurfaceValuesStateLike | undefined): ValuesWant | null {
  return sv ? { auto: sv.auto, range: sv.range, source: sv.source ?? "image" } : null;
}
type SurfaceValuesStateLike = NonNullable<SceneObject["surfaceValues"]>;

/**
 * 表面に画像の値を色で貼る（`range` を省略すると自動＝標本の有限値の最小〜最大）。貼れたら true。
 * 範囲だけ変えるときも同じ関数（連続操作は 1 つの undo にまとめる）。
 */
export function applySurfaceValues(id: string, range?: [number, number], source: "image" | "plugin" = "image"): boolean {
  if (!(source === "plugin" ? canApplyPluginValues(id) : canApplySurfaceValues(id))) return false;
  if (range && !isUsableRange(range)) return false; // 手入力が使えない値なら、いまの色分けを変えない
  const prev = getSceneObject(id)?.surfaceValues;
  const want: ValuesWant = range ? { auto: false, range, source } : { auto: true, source };
  if (!refreshSurfaceValuesInternal(id, want)) {
    // 値が 1 つも取れない・範囲が退化など: 貼れなかった。直前に貼っていたなら、そのまま戻す（黙って単色にしない）。
    if (prev) refreshSurfaceValuesInternal(id, wantOf(prev));
    return false;
  }
  const next = getSceneObject(id)?.surfaceValues;
  record({
    label: "表面の値の色分け",
    coalesceKey: `values:${id}`,
    undo: () => void refreshSurfaceValuesInternal(id, wantOf(prev)),
    redo: () => void refreshSurfaceValuesInternal(id, wantOf(next)),
  });
  return true;
}

/** 値の色分けをやめて単色へ戻す。 */
export function clearSurfaceValues(id: string): void {
  const prev = getSceneObject(id)?.surfaceValues;
  if (!prev) return;
  refreshSurfaceValuesInternal(id, null);
  record({
    label: "表面の値の色分け: 単色",
    undo: () => void refreshSurfaceValuesInternal(id, wantOf(prev)),
    redo: () => void refreshSurfaceValuesInternal(id, null),
  });
}

/** dev・検査用: 物体の頂点から n 点を等間隔に取り、座標（LPS mm）と、いま貼っている色の元の値（画像なら標本化し直し・プラグインなら渡された値）を返す。 */
export function readSurfaceValueSamples(id: string, n: number): { points: [number, number, number][]; values: number[]; colors: number[][] } | null {
  const d = dataById.get(id);
  const pts = d?.polydata ? polyPoints(d.polydata) : null;
  if (!d || !pts) return null;
  const count = pts.length / 3;
  const step = Math.max(1, Math.floor(count / Math.max(1, n)));
  const idx: number[] = [];
  for (let i = 0; i < count && idx.length < n; i += step) idx.push(i);
  let values: number[];
  if (getSceneObject(id)?.surfaceValues?.source === "plugin") {
    const ev = d.externalValues;
    if (!ev) return null;
    values = idx.map((v) => ev[v]);
  } else {
    const src = valueSourceFn?.();
    if (!src) return null;
    const sub = new Float32Array(idx.length * 3);
    idx.forEach((v, i) => { sub[i * 3] = pts[v * 3]; sub[i * 3 + 1] = pts[v * 3 + 1]; sub[i * 3 + 2] = pts[v * 3 + 2]; });
    values = Array.from(sampleSurfaceValues(sub, src));
  }
  const arr = d.polydata.getPointData().getArrayByName?.(SURFACE_VALUE_COLORS)?.getData?.() as ArrayLike<number> | undefined;
  return {
    points: idx.map((v) => [pts[v * 3], pts[v * 3 + 1], pts[v * 3 + 2]] as [number, number, number]),
    values,
    colors: idx.map((v) => (arr ? [arr[v * 3], arr[v * 3 + 1], arr[v * 3 + 2]] : [])),
  };
}

/** ROI の表示用メッシュ。体積と同じく、元スライスの位置と幅で立ち上げた形にする。 */
function roiSurface(lv: LabelVolume, smooth = false): Any | null {
  const c = volumeDepth;
  const nz = lv.geom.dims[2];
  const ranges =
    c?.gridIndexOf && c.positions && c.gridCount === nz
      ? slabRanges(nz, lv.geom.spacing[2], { gridIndexOf: c.gridIndexOf, positions: c.positions })
      : undefined;
  return labelVolumeToSlabSurface(lv, { ranges, smooth });
}

/** ROI の表示をなめらかにする／階段状に戻す。体積は変えない。 */
export function setRoiSmooth(id: string, smooth: boolean): void {
  const d = dataById.get(id);
  if (!d?.labelVolume || !d.ma) return;
  const surf = roiSurface(d.labelVolume, smooth);
  d.polydata = surf ?? undefined;
  try {
    d.ma.mapper.setInputData(surf ?? vtkPolyData.newInstance());
  } catch {
    /* ignore */
  }
  const m = surf ? measureMesh(surf) : null;
  updateSceneObject(id, {
    smooth,
    surfaceAreaMm2: m?.surfaceAreaMm2 ?? 0,
    diameters: m?.diameters ?? [0, 0, 0],
    numTriangles: m?.numTriangles ?? 0,
  });
  refreshOrClip(id);
  render();
}

/** ROI の体積。メッシュ（元スライスの角柱）で求める。表示用の滑らかなメッシュの体積は使わない。奥行きが不明なら undefined。 */
function roiMeshVolume(lv: LabelVolume): { volumeMm3?: number; source?: DepthSource } {
  if (volumeDepth && (volumeDepth.source === "unknown" || volumeDepth.kind === "duplicates")) {
    return { source: volumeDepth.source };
  }
  const depth = volumeDepth?.gridIndexOf
    ? { gridIndexOf: volumeDepth.gridIndexOf, widths: volumeDepth.widths }
    : undefined;
  const r = labelVolumeMeshVolume(lv.data, lv.geom.dims, lv.geom.spacing, depth);
  return { volumeMm3: r.volumeMm3, source: volumeDepth?.source };
}

/** メッシュ（`vtkPolyData`, LPS mm）をシーンに追加。追加した id を返す。 */
export function addMeshObject(polydata: Any, opts: AddOptions = {}): string | null {
  if (!polydata || polydata.getNumberOfPoints?.() === 0) return null;
  const id = nextSceneId("mesh");
  const color = nextColor(opts.color);
  const opacity = opts.opacity ?? 1;
  const ma = makeSurfaceActor(polydata, { color, opacity, visible: true });
  const data: SceneData = { polydata, ma };
  const m = measureMesh(polydata);
  // 開いた面（ボリュームの端に触れる等値面など）の体積は、符号付き四面体の和では意味を持たない。出さない。
  const closed = opts.closed ?? validateMesh(polydata).isClosed;
  const obj: SceneObject = {
    id,
    kind: "mesh",
    name: opts.name ?? `Mesh ${id.split("-")[1]}`,
    color,
    opacity,
    visible: true,
    displayMode: "float",
    representation: "surface",
    source: opts.source,
    volumeMm3: closed ? m.volumeMm3 : undefined,
    volumeMl: closed ? m.volumeMl : undefined,
    surfaceAreaMm2: m.surfaceAreaMm2,
    diameters: m.diameters,
    numTriangles: m.numTriangles,
  };
  attachObjectInternal(id, obj, data);
  recordAdd(id, obj, data);
  return id;
}

/**
 * 3D ROI（LabelVolume, 実空間 labelmap）をシーンに追加。
 * 表示メッシュも体積も、元のスライスの位置と幅で立ち上げた同じ形（slabMesh）から作る。
 */
export function addRoiObject(lv: LabelVolume, opts: AddOptions = {}): string | null {
  const surf = roiSurface(lv);
  if (!surf) return null;
  const id = nextSceneId("roi");
  const color = nextColor(opts.color);
  const opacity = opts.opacity ?? 0.5;
  const ma = makeSurfaceActor(surf, { color, opacity, visible: true });
  const data: SceneData = { polydata: surf, labelVolume: lv, ma };
  const voxels = countForeground(lv);
  const m = measureMesh(surf);
  const own = opts.volumeOverride
    ? { volumeMm3: opts.volumeOverride.volumeMm3, source: opts.volumeOverride.depthSource }
    : roiMeshVolume(lv);
  const volumeMm3 = own.volumeMm3;
  const obj: SceneObject = {
    id,
    kind: "roi",
    name: opts.name ?? `ROI ${id.split("-")[1]}`,
    color,
    opacity,
    visible: true,
    displayMode: "float",
    representation: "surface",
    source: opts.source,
    voxels,
    volumeDepthSource: own.source,
    volumeMm3,
    volumeMl: volumeMm3 === undefined ? undefined : volumeMm3 / 1000,
    surfaceAreaMm2: m.surfaceAreaMm2,
    diameters: m.diameters,
    numTriangles: m.numTriangles,
  };
  attachObjectInternal(id, obj, data);
  recordAdd(id, obj, data);
  return id;
}

/** add 操作を Undo/Redo に記録（undo=detach, redo=attach。アクターは保持）。 */
function recordAdd(id: string, obj: SceneObject, data: SceneData): void {
  record({
    label: obj.name,
    undo: () => detachObjectInternal(id),
    redo: () => attachObjectInternal(id, obj, data),
  });
}

const REPRESENTATION_LABEL: Record<SceneRepresentation, string> = { surface: "面", wireframe: "線", points: "点" };

/** 描き方（面・線・点）を設定。選んだ物体の見た目だけを変え、計測・ピッキングは変えない。 */
export function setObjectRepresentation(id: string, representation: SceneRepresentation): void {
  // 線の束は線のまま描く（面・辺・点の切り替えは意味を持たない）。
  if (getSceneObject(id)?.kind === "lines") return;
  const old = getSceneObject(id)?.representation ?? "surface";
  if (old === representation) return;
  applyRepresentationInternal(id, representation);
  record({
    label: `描き方: ${REPRESENTATION_LABEL[representation]}`,
    undo: () => applyRepresentationInternal(id, old),
    redo: () => applyRepresentationInternal(id, representation),
  });
}

function mapperValueColorCount(id: string): number {
  const input = dataById.get(id)?.ma?.mapper.getInputData?.();
  return input?.getPointData?.()?.getArrayByName?.(SURFACE_VALUE_COLORS)?.getNumberOfTuples?.() ?? 0;
}

/** dev・検査用: 各物体の store の描き方と、アクターから読んだ値（食い違いを拾う）。 */
export function readSceneActorStates(): {
  id: string; kind: string; storeRepresentation: SceneRepresentation; actorRepresentation: number | null;
  color: [number, number, number] | null; opacity: number | null; visible: boolean | null;
  /** mapper が点データの色を使っているか（値の色分け中）。 */
  scalarVisibility: boolean | null;
  /** 色の配列の数（mapper が今使っている polydata の点データ。無ければ 0）。 */
  valueColorCount: number;
  /** mapper が今使っている polydata の点の数（クリップ後は基準メッシュと違う）。 */
  inputPointCount: number;
}[] {
  return getSceneObjects().map((o) => {
    const p = dataById.get(o.id)?.ma?.actor.getProperty();
    const actor = dataById.get(o.id)?.ma?.actor;
    return {
      id: o.id, kind: o.kind, storeRepresentation: o.representation,
      actorRepresentation: p ? p.getRepresentation() : null,
      color: p ? (p.getColor() as [number, number, number]) : null,
      opacity: p ? p.getOpacity() : null,
      visible: actor ? actor.getVisibility() : null,
      scalarVisibility: dataById.get(o.id)?.ma ? !!dataById.get(o.id)?.ma?.mapper.getScalarVisibility() : null,
      valueColorCount: mapperValueColorCount(o.id),
      inputPointCount: dataById.get(o.id)?.ma?.mapper.getInputData?.()?.getNumberOfPoints?.() ?? 0,
    };
  });
}

/** 表示モード（float=カット非対象 / embedded=クリップ箱と一緒にカット）を設定。 */
export function setObjectDisplayMode(id: string, mode: "float" | "embedded"): void {
  const old = getSceneObject(id)?.displayMode ?? "float";
  if (old === mode) return;
  // プラグインの頂点ごとの値は、クリップの切り口の頂点には無い。埋め込みにはしない（値を推測で埋めない）。
  if (mode === "embedded" && getSceneObject(id)?.surfaceValues?.source === "plugin") return;
  applyDisplayModeInternal(id, mode);
  record({
    label: `Display: ${mode}`,
    undo: () => applyDisplayModeInternal(id, old),
    redo: () => applyDisplayModeInternal(id, mode),
  });
}

export function setObjectColor(id: string, color: V3): void {
  const old = getSceneObject(id)?.color;
  applyColorInternal(id, color);
  if (old) {
    record({
      label: "Color",
      coalesceKey: `color:${id}`,
      undo: () => applyColorInternal(id, old),
      redo: () => applyColorInternal(id, color),
    });
  }
}

export function setObjectOpacity(id: string, opacity: number): void {
  const old = getSceneObject(id)?.opacity;
  applyOpacityInternal(id, opacity);
  if (old != null) {
    record({
      label: "Opacity",
      coalesceKey: `opacity:${id}`,
      undo: () => applyOpacityInternal(id, old),
      redo: () => applyOpacityInternal(id, opacity),
    });
  }
}

export function setObjectVisible(id: string, visible: boolean): void {
  const old = getSceneObject(id)?.visible ?? true;
  applyVisibleInternal(id, visible);
  record({
    label: visible ? "Show" : "Hide",
    undo: () => applyVisibleInternal(id, old),
    redo: () => applyVisibleInternal(id, visible),
  });
}

export function renameObject(id: string, name: string): void {
  updateSceneObject(id, { name });
}

export function removeObject(id: string): void {
  const d = dataById.get(id);
  const obj = getSceneObject(id);
  if (!d || !obj) {
    removeSceneObject(id);
    return;
  }
  // アクターは delete せず detach（undo で復元できるよう data/obj を closure が保持）。
  detachObjectInternal(id);
  record({
    label: `Delete ${obj.name}`,
    undo: () => attachObjectInternal(id, obj, d),
    redo: () => detachObjectInternal(id),
  });
}

export interface PluginSurfaceInput {
  /** 基準メッシュ（LPS mm の vtkPolyData）。 */
  polydata: Any;
  /** 頂点ごとの値（頂点数と同じ長さ・NaN＝値なし）。"image" は表示中の画像の値を貼る。 */
  values: Float32Array | "image" | "none";
  color?: V3;
  opacity?: number;
  info: PluginValuesInfo;
}

/**
 * プラグインが渡したメッシュを、頂点ごとの値の色つきで足す。同じ `info.key` の物体があれば先に外して置き換える。
 * 追加した id。値が使えない（頂点数の不一致・有限値が無い・範囲が退化）ときは物体を足さず null（黙って単色で出さない）。
 */
export function addPluginSurfaceObject(input: PluginSurfaceInput): string | null {
  const { polydata, values, info } = input;
  const n = polydata?.getNumberOfPoints?.() ?? 0;
  if (!n) return null;
  if (values instanceof Float32Array) {
    if (values.length !== n) return null;
    // 範囲を指定せず有限値も無い、または指定の範囲が使えない: 置き換える前に断る（いまの物体を壊さない）。
    if (info.range ? !isUsableRange(info.range) : !autoRange(values)) return null;
  } else if (values === "image" && !valueSourceFn?.()) {
    return null;
  }
  const old = findPluginSurfaceByKey(info.key);
  if (old) removeObject(old);
  const id = addMeshObject(polydata, { name: info.label, color: input.color, opacity: input.opacity });
  if (!id) return null;
  updateSceneObject(id, { pluginValues: info });
  if (values === "none") return id;
  const d = dataById.get(id);
  let ok: boolean;
  if (values === "image") {
    ok = applySurfaceValues(id, info.range);
  } else {
    if (d) d.externalValues = values;
    ok = applySurfaceValues(id, info.range, "plugin");
  }
  if (!ok) {
    // 事前の検査をすり抜けて貼れなかった物体は残さない（単色で黙って出さない）。
    detachObjectInternal(id);
    return null;
  }
  return id;
}

export interface PluginLinesInput {
  /** x,y,z（LPS mm）の並び。 */
  points: Float32Array;
  /** 線 l の点は [offsets[l], offsets[l+1])。 */
  offsets: Uint32Array;
  /** 点ごとの RGB（0〜255）。長さ = 点数 × 3。 */
  colors: Uint8Array;
  info: Omit<PluginLinesInfo, "lineCount" | "pointCount">;
}

/** 点・線の区切り・点ごとの色から、線のセルを持つ vtkPolyData を作る（点の並びは変えない）。 */
export function linesPolyData(points: Float32Array, offsets: Uint32Array, colors: Uint8Array): Any {
  const nl = offsets.length - 1;
  const cells = new Uint32Array(points.length / 3 + nl);
  let w = 0;
  for (let l = 0; l < nl; l++) {
    const a = offsets[l];
    const b = offsets[l + 1];
    cells[w++] = b - a;
    for (let i = a; i < b; i++) cells[w++] = i;
  }
  const pd: Any = vtkPolyData.newInstance();
  pd.getPoints().setData(points, 3);
  pd.getLines().setData(cells);
  pd.getPointData().setScalars(vtkDataArray.newInstance({ name: TUBE_COLOR_ARRAY, numberOfComponents: 3, values: colors }));
  return pd;
}

/**
 * プラグインが渡した線の束を、点ごとの色つきの線のまま足す（管にしない）。同じ `info.key` の線があれば先に外して置き換える。
 * 追加した id。形が合わない（点が無い・色の数が違う・区切りが点数と合わない）ときは足さず null。
 */
export function addPluginLinesObject(input: PluginLinesInput): string | null {
  const { points, offsets, colors, info } = input;
  const np = points.length / 3;
  const nl = offsets.length - 1;
  if (!np || nl < 1 || points.length % 3 !== 0 || colors.length !== points.length || offsets[0] !== 0 || offsets[nl] !== np) return null;
  const old = findPluginLinesByKey(info.key);
  if (old) removeObject(old);
  const pd = linesPolyData(points, offsets, colors);
  const id = nextSceneId("lines");
  const color: V3 = [1, 1, 1];
  const ma = makeSurfaceActor(pd, { color, opacity: 1, visible: true });
  // 点データの RGB をそのまま色として使う（LUT を通さない）。線は面の法線を持たないので、陰影を付けない。
  ma.mapper.setScalarVisibility(true);
  ma.mapper.setColorModeToDirectScalars?.();
  ma.mapper.setScalarModeToUsePointData?.();
  const prop = ma.actor.getProperty();
  prop.setLighting?.(false);
  const dpr = typeof window !== "undefined" && window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
  prop.setLineWidth?.(WIREFRAME_LINE_WIDTH_CSS_PX * dpr);
  const data: SceneData = { polydata: pd, ma };
  const obj: SceneObject = {
    id,
    kind: "lines",
    name: info.label,
    color,
    opacity: 1,
    visible: true,
    displayMode: "float",
    representation: "surface",
    pluginLines: { ...info, lineCount: nl, pointCount: np },
  };
  attachObjectInternal(id, obj, data);
  recordAdd(id, obj, data);
  return id;
}

/** dev・検査用: 線の束ごとの本数・点数・範囲と、mapper が実際に使っている点と色の標本（線ごとに先頭・中央・末尾）。 */
export function readPluginLinesStates(maxLines = 20): {
  id: string; key: string; name: string; visible: boolean; lineCount: number; pointCount: number;
  bounds: [number, number, number, number, number, number];
  scalarVisibility: boolean; mapperPointCount: number; mapperLineCells: number;
  samples: { line: number; points: number[][]; colors: number[][] }[];
}[] {
  return getSceneObjects().filter((o) => o.kind === "lines" && o.pluginLines).map((o) => {
    const ma = dataById.get(o.id)?.ma;
    const pd = ma?.mapper.getInputData?.();
    const pts = (pd?.getPoints?.()?.getData?.() ?? new Float32Array(0)) as Float32Array;
    const cells = (pd?.getLines?.()?.getData?.() ?? new Uint32Array(0)) as Uint32Array;
    const cols = (pd?.getPointData?.()?.getScalars?.()?.getData?.() ?? new Uint8Array(0)) as Uint8Array;
    const b: [number, number, number, number, number, number] = [Infinity, -Infinity, Infinity, -Infinity, Infinity, -Infinity];
    for (let i = 0; i < pts.length; i += 3) for (let a = 0; a < 3; a++) {
      if (pts[i + a] < b[a * 2]) b[a * 2] = pts[i + a];
      if (pts[i + a] > b[a * 2 + 1]) b[a * 2 + 1] = pts[i + a];
    }
    const samples: { line: number; points: number[][]; colors: number[][] }[] = [];
    let nCells = 0;
    for (let i = 0; i < cells.length; i += cells[i] + 1, nCells++) {
      if (nCells >= maxLines) continue;
      const n = cells[i];
      const idx = [cells[i + 1], cells[i + 1 + (n >> 1)], cells[i + n]];
      samples.push({
        line: nCells,
        points: idx.map((k) => [pts[k * 3], pts[k * 3 + 1], pts[k * 3 + 2]]),
        colors: idx.map((k) => [cols[k * 3], cols[k * 3 + 1], cols[k * 3 + 2]]),
      });
    }
    return {
      id: o.id, key: o.pluginLines!.key, name: o.name, visible: !!ma?.actor.getVisibility(),
      lineCount: o.pluginLines!.lineCount, pointCount: o.pluginLines!.pointCount, bounds: b,
      scalarVisibility: !!ma?.mapper.getScalarVisibility(), mapperPointCount: pts.length / 3, mapperLineCells: nCells, samples,
    };
  });
}

/** 同じ key で足したプラグインの線の束の id（無ければ undefined）。 */
export function findPluginLinesByKey(key: string): string | undefined {
  return getSceneObjects().find((o) => o.kind === "lines" && o.pluginLines?.key === key)?.id;
}

/** 同じ key で足したプラグインの物体の id（無ければ undefined）。 */
export function findPluginSurfaceByKey(key: string): string | undefined {
  return getSceneObjects().find((o) => o.pluginValues?.key === key)?.id;
}

/** ROI → メッシュ（新規メッシュオブジェクトを生成）。生成した id か null。 */
export function convertRoiToMesh(id: string): string | null {
  const d = dataById.get(id);
  const obj = getSceneObject(id);
  if (!d?.labelVolume) return null;
  const mesh = roiSurface(d.labelVolume, !!obj?.smooth);
  if (!mesh) return null;
  return addMeshObject(mesh, { name: `${obj?.name ?? "ROI"} → mesh` });
}

/** メッシュ → 3D ROI（指定幾何にボクセル化して新規 ROI オブジェクトを生成）。生成した id か null。 */
export function convertMeshToRoi(id: string, geom: VolumeGeom): string | null {
  const d = dataById.get(id);
  const obj = getSceneObject(id);
  if (!d?.polydata) return null;
  const lv = meshToLabelVolume(d.polydata, geom);
  if (!lv) return null;
  return addRoiObject(lv, { name: `${obj?.name ?? "Mesh"} → ROI` });
}

/** エクスポート用: 表示メッシュ（ROI は表面メッシュ）を取得。 */
export function getObjectPolyData(id: string): Any | null {
  return dataById.get(id)?.polydata ?? null;
}

export function getObjectLabelVolume(id: string): LabelVolume | null {
  return dataById.get(id)?.labelVolume ?? null;
}

/** シーンにある ROI の中身（一覧の順）。中身を差し替えると lv は別の物になる（参照で変化を見分けられる）。 */
export function getRoiLabelSources(): { id: string; lv: LabelVolume }[] {
  const out: { id: string; lv: LabelVolume }[] = [];
  for (const o of getSceneObjects()) {
    if (o.kind !== "roi") continue;
    const lv = dataById.get(o.id)?.labelVolume;
    if (lv) out.push({ id: o.id, lv });
  }
  return out;
}

// ── 3D Cut（lasso スカルプト）──────────────────────────────────
/**
 * ROI の labelmap データを差し替え、表面メッシュ・計測サマリを再構築する（記録なし・内部）。
 * data の長さは既存 geom と一致している前提。
 */
function applyRoiVolumeInternal(id: string, data: Uint8Array): void {
  const d = dataById.get(id);
  if (!d?.labelVolume || !d.ma) return;
  const lv: LabelVolume = { geom: d.labelVolume.geom, data, voxelMm3: d.labelVolume.voxelMm3 };
  d.labelVolume = lv;
  const surf = roiSurface(lv, !!getSceneObject(id)?.smooth);
  d.polydata = surf ?? undefined;
  try {
    d.ma.mapper.setInputData(surf ?? vtkPolyData.newInstance());
  } catch {
    /* ignore */
  }
  const voxels = countForeground(lv);
  const own = roiMeshVolume(lv);
  const volumeMm3 = own.volumeMm3;
  const m = surf ? measureMesh(surf) : null;
  updateSceneObject(id, {
    voxels,
    volumeDepthSource: own.source,
    volumeMm3,
    volumeMl: volumeMm3 === undefined ? undefined : volumeMm3 / 1000,
    surfaceAreaMm2: m?.surfaceAreaMm2 ?? 0,
    diameters: m?.diameters ?? [0, 0, 0],
    numTriangles: m?.numTriangles ?? 0,
  });
  refreshOrClip(id);
  render();
}

/** カット結果。 */
export interface CutResult {
  removed: number;
}

/**
 * 選択 ROI に対し、画面上の投げ縄（`polygon`, CSS px）で視線方向のパンチカットを行う。
 * 各前景ボクセルを `project`（world→CSS。カメラ状態から作る）で投影し、多角形内/外で除去する。
 * mode="inside" は多角形内を除去、"outside" は多角形内だけ残す。
 *
 * - 座標は全て実空間 LPS mm（`voxelToWorld`）。actor 回転で蓄積した向きはアクター行列で反映。
 * - 1 個も除去しなければ変更せず `{removed:0}`。除去があれば Undo/Redo に記録。
 */
export function cutRoiLasso(
  id: string,
  polygon: [number, number][],
  project: Projector,
  mode: CutMode,
): CutResult | null {
  const d = dataById.get(id);
  if (!d?.labelVolume || !d.ma || polygon.length < 3) return null;
  const lv = d.labelVolume;
  const [nx, ny, nz] = lv.geom.dims;
  const frame = nx * ny;
  const src = lv.data;
  if (src.length !== frame * nz) return null;

  const xform = makeActorTransform(d.ma.actor);
  const next = src.slice();
  let removed = 0;
  const inLasso = makeLassoTest(polygon);
  for (let k = 0; k < nz; k++) {
    const kBase = k * frame;
    for (let j = 0; j < ny; j++) {
      const jBase = kBase + j * nx;
      for (let i = 0; i < nx; i++) {
        const idx = jBase + i;
        if (src[idx] === 0) continue;
        const world = xform(voxelToWorld(lv.geom, i, j, k));
        const css = project(world);
        const inside = css ? inLasso(css[0], css[1]) : false;
        const remove = mode === "inside" ? inside : !inside;
        if (remove) {
          next[idx] = 0;
          removed++;
        }
      }
    }
  }
  if (removed === 0) return { removed: 0 };

  const before = src; // 現在の配列を undo 用に温存
  applyRoiVolumeInternal(id, next);
  record({
    label: `Cut ${mode}`,
    undo: () => applyRoiVolumeInternal(id, before),
    redo: () => applyRoiVolumeInternal(id, next),
  });
  return { removed };
}

// ── 3D 計測（ルーラー・ピッキング）────────────────────────────
/** 表面ピッキング結果。 */
export interface SurfaceHit {
  /** ヒット点（患者 LPS mm）。 */
  point: V3;
  /** レイ原点からの距離 mm。 */
  dist: number;
  objectId: string;
}

/**
 * world 視線レイをシーンの**可視なメッシュ/ROI/中心線表面**に交差させ、最も手前のヒット点を返す。
 * `RayMeshIntersector`（Möller-Trumbore）を全可視表面に適用。ヒットなしは null。
 * actor 回転モードで蓄積した向きは各オブジェクトのアクター行列で反映（頂点を rendered-world へ）。
 */
export function surfaceTransformOf(objectId: string) {
  return makeActorTransform(dataById.get(objectId)?.ma?.actor);
}

export function pickSurfacePoint(ray: Ray, ignoreIds: readonly (string | null)[] = []): SurfaceHit | null {
  let best: SurfaceHit | null = null;
  for (const [id, d] of dataById) {
    if (!d.polydata || ignoreIds.includes(id)) continue;
    if (getSceneObject(id)?.visible === false) continue;
    // 線の束は面を持たない（拾う表面が無い）。数百万点の写しを作らずに飛ばす。
    if (getSceneObject(id)?.kind === "lines") continue;
    let arrays: { points: Float64Array; tris: Uint32Array };
    try {
      arrays = getMeshArrays(d.polydata);
    } catch {
      continue;
    }
    const { points, tris } = arrays;
    if (!tris.length) continue;
    const xform = makeActorTransform(d.ma?.actor);
    for (let t = 0; t < tris.length; t += 3) {
      const a = tris[t] * 3, b = tris[t + 1] * 3, c = tris[t + 2] * 3;
      const v0 = xform([points[a], points[a + 1], points[a + 2]]);
      const v1 = xform([points[b], points[b + 1], points[b + 2]]);
      const v2 = xform([points[c], points[c + 1], points[c + 2]]);
      const dist = rayTriangleIntersect(ray, v0, v1, v2);
      if (dist != null && (!best || dist < best.dist)) {
        best = {
          point: [
            ray.origin[0] + ray.dir[0] * dist,
            ray.origin[1] + ray.dir[1] * dist,
            ray.origin[2] + ray.dir[2] * dist,
          ],
          dist,
          objectId: id,
        };
      }
    }
  }
  return best;
}

/** 2 点（患者 LPS mm）から計測ラインを追加し Undo に記録。追加した id を返す。 */
export function addMeasurement3D(a: V3, b: V3): string {
  const id = nextMeasureId();
  const distMm = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  const m: Measurement3D = { id, a, b, distMm, ...measurePhase() };
  addMeasurement(m);
  render();
  record({
    label: `Measure ${distMm.toFixed(1)}mm`,
    undo: () => {
      removeMeasurement(id);
      render();
    },
    redo: () => {
      addMeasurement(m);
      render();
    },
  });
  return id;
}

/** ルーラー編集（端点/全体ドラッグ）をライブ更新（記録なし・ドラッグ中の連続反映に使う）。 */
export function applyMeasurement(id: string, a: V3, b: V3): void {
  updateMeasurement(id, a, b);
  render();
}

/**
 * ルーラー編集を確定して Undo に記録する（1 ドラッグ＝1 コマンド。down 時の before と up 時の after で 1 つ）。
 */
export function commitMeasurement(id: string, before: { a: V3; b: V3 }, after: { a: V3; b: V3 }, label: string): void {
  updateMeasurement(id, after.a, after.b);
  render();
  record({
    label,
    undo: () => {
      updateMeasurement(id, before.a, before.b);
      render();
    },
    redo: () => {
      updateMeasurement(id, after.a, after.b);
      render();
    },
  });
}

/** 計測ラインを削除し Undo に記録。 */
export function removeMeasurement3D(id: string): void {
  const m = getMeasurements().find((x) => x.id === id);
  if (!m) return;
  removeMeasurement(id);
  render();
  record({
    label: "Delete measurement",
    undo: () => {
      addMeasurement(m);
      render();
    },
    redo: () => {
      removeMeasurement(id);
      render();
    },
  });
}

/** 画素から作った物の数。時相を変えると中身が合わなくなる（シーンの物体・計測）。 */
export function voxelDerivedCounts(): { objects: number; measurements: number } {
  // 定規は患者座標で保存し、時相ごとに出し分ける。画素から作った物ではないので、時相の切り替えを止めない。
  return { objects: getSceneObjects().length, measurements: 0 };
}

/** 画素から作った物をすべて捨てる（元に戻せない。履歴も消す）。時相を変える前に、利用者の同意を得てから呼ぶ。 */
export function discardVoxelDerived(): void {
  for (const o of getSceneObjects().slice()) {
    cancelClipRecompute(o.id);
    const d = dataById.get(o.id);
    if (d) disposeData(d);
    dataById.delete(o.id);
    removeSceneObject(o.id);
  }
  clearUndo();
  render();
}

/** カメラ fit 用: 全オブジェクトの有無。 */
export function hasSceneObjects(): boolean {
  return getSceneObjects().length > 0;
}

// ── 中心線（Centerline3D）オブジェクト ───────────────────

/** Centerline3D を 1mm 間隔でサンプルした world 点列。 */
function sampleCenterline(cl: Centerline3D, stepMm = 1): V3[] {
  const total = cl.getTotalLength();
  const pts: V3[] = [];
  if (total <= 0) {
    return cl.size() ? [cl.getControlPoint(0) as V3] : [];
  }
  const n = Math.max(2, Math.ceil(total / stepMm) + 1);
  for (let i = 0; i < n; i++) {
    const arc = (total * i) / (n - 1);
    pts.push(cl.frameAt(arc, "ROTATION_MINIMIZING").position as V3);
  }
  return pts;
}

/**
 * 点列 → チューブ polydata（中心線の可視化）。
 *
 * <p>`pointColors`（RGB 0..255・入力点ごと）を渡すと、それを点データとして載せる。
 * vtkTubeFilter は `outPD.passData` で**入力点のデータを生成した各点へ複製する**ので、
 * 管の表面に元の点の色がそのまま乗る（実装を確認済み）。
 */
function buildTube(points: V3[], radiusMm: number, pointColors?: Uint8Array): Any {
  const flat = new Float32Array(points.length * 3);
  for (let i = 0; i < points.length; i++) {
    flat[i * 3] = points[i][0];
    flat[i * 3 + 1] = points[i][1];
    flat[i * 3 + 2] = points[i][2];
  }
  const lines = new Uint32Array(points.length + 1);
  lines[0] = points.length;
  for (let i = 0; i < points.length; i++) lines[i + 1] = i;
  const pd: Any = vtkPolyData.newInstance();
  pd.getPoints().setData(flat, 3);
  pd.getLines().setData(lines);
  const hasColors = !!pointColors && pointColors.length === points.length * 3;
  if (hasColors) {
    pd.getPointData().setScalars(
      vtkDataArray.newInstance({ name: TUBE_COLOR_ARRAY, numberOfComponents: 3, values: pointColors }),
    );
  }
  const tube: Any = vtkTubeFilter.newInstance();
  tube.setInputData(pd);
  tube.setRadius(radiusMm);
  tube.setNumberOfSides(10);
  tube.setCapping(true);
  const out = tube.getOutputData();
  if (!(out && out.getNumberOfPoints?.() > 0)) return pd;
  // 🚨 **管にした後、色をアクティブなスカラーに立て直す。** `vtkTubeFilter` は配列を
  //    運ぶだけで、アクティブにはしてくれない（`tubeColors.ts` に実測と理由）。
  //    これを忘れると、色は黙って無視されてアクターの単色になる。
  if (hasColors) activateTubeColors(out);
  return out;
}

/** Centerline3D をシーンに追加（チューブ表示）。Virtual endoscopy ウィンドウへ経路として渡せる。 */
export function addCenterlineObject(cl: Centerline3D, opts: AddOptions = {}): string | null {
  const pts = sampleCenterline(cl, 1);
  if (pts.length < 2) return null;
  const id = nextSceneId("cl");
  const color = opts.color ?? [0, 0.9, 1]; // シアン
  const opacity = opts.opacity ?? 1;
  const total = cl.getTotalLength();
  const radius = Math.max(0.4, Math.min(2, total / 200));
  // 点ごとの色が来ていれば、表示標本（1mm 間隔）へ最近傍で貼り直してから管にする。
  const colors = opts.pointColors ? resampleColorsNearest(opts.pointColors, pts.length) : undefined;
  const tube = buildTube(pts, radius, colors);
  const ma = makeSurfaceActor(tube, { color, opacity, visible: true });
  if (colors) {
    // 点データの RGB をそのまま色として使う（LUT を通さない＝色の決定は vesselColorMap 側に閉じる）。
    ma.mapper.setScalarVisibility(true);
    ma.mapper.setColorModeToDirectScalars?.();
    ma.mapper.setScalarModeToUsePointData?.();
  }
  const data: SceneData = { polydata: tube, centerline: cl, ma };
  const obj: SceneObject = {
    id,
    kind: "centerline",
    name: opts.name ?? `Centerline ${id.split("-")[1]}`,
    color,
    opacity,
    visible: true,
    displayMode: "float",
    representation: "surface",
    lengthMm: total,
    lengthMl: undefined,
  };
  attachObjectInternal(id, obj, data);
  recordAdd(id, obj, data);
  return id;
}

export function getObjectCenterline(id: string): Centerline3D | null {
  return dataById.get(id)?.centerline ?? null;
}

/** 中心線抽出結果（解析サマリ）。 */
export interface CenterlineExtractResult {
  centerlineId: string;
  summary: ReturnType<typeof graphSummary>;
}

/**
 * 選択オブジェクト（ROI or メッシュ）から中心線を抽出し、最長路をシーンに追加する。
 * メッシュは表示ボリューム幾何（`setClipContext` の geom）へボクセル化してから骨格化。
 */
export function extractCenterlineFromObject(
  id: string,
  opts: { simplifyEpsilonMm?: number; pruneMinLengthMm?: number } = {},
): CenterlineExtractResult | null {
  const d = dataById.get(id);
  const obj = getSceneObject(id);
  if (!d) return null;
  // labelVolume を用意（ROI はそのまま、メッシュはボクセル化）。
  let lv: LabelVolume | null = d.labelVolume ?? null;
  if (!lv && d.polydata && clipGeom) lv = meshToLabelVolume(d.polydata, clipGeom);
  if (!lv) return null;
  const graph: CenterlineGraph | null = extractCenterlineGraph(lv, {
    simplifyEpsilonMm: opts.simplifyEpsilonMm ?? 0.5,
    pruneMinLengthMm: opts.pruneMinLengthMm ?? 5,
  });
  if (!graph) return null;
  const cl = graph.longestPath();
  if (!cl || cl.size() < 2) return null;
  const centerlineId = addCenterlineObject(cl, { name: `${obj?.name ?? "Object"} centerline` });
  if (!centerlineId) return null;
  return { centerlineId, summary: graphSummary(graph) };
}

/** 中心線オブジェクトの制御点（患者座標 LPS・mm）。中心線でなければ null。Virtual endoscopy ウィンドウへ経路として渡す。 */
export function getCenterlinePoints(id: string): V3[] | null {
  const cl = dataById.get(id)?.centerline;
  return cl ? cl.getControlPointsSnapshot().map((p) => [p[0], p[1], p[2]] as V3) : null;
}
