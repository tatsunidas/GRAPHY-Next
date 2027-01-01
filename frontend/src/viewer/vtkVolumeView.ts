/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 3D Viewer の描画コア（**pure VTK.js**）。旧 GRAPHY（LWJGL 自前 GL）の思想をブラウザの vtk.js で再現する。
 *
 * 設計判断（2026-07-02・ユーザー選択）: cornerstone VOLUME_3D の制約（blend no-op / clipping-plane CONTEXT_LOST /
 * オフスクリーン interactor でウィジェット操作不可 / 回転後 worldToCanvas 不正確）を回避するため、`#viewer3d` の
 * **描画＋操作だけ pure VTK.js** にする。ボリューム構築（`buildMprVolume`＝ガントリチルト補正込み）は cornerstone を
 * 流用し、その `vtkImageData` を**横取り**して pure vtk の `vtkGenericRenderWindow`（オンスクリーン＋本物の interactor）
 * に渡す。これにより:
 *  - vtk ウィジェット（`ImageCroppingWidget`）の**マウスドラッグがそのまま効く**（GRAPHY 的なドラッグ ROI）。
 *  - 座標変換は vtk 本来のカメラ数学で正確（回転しても破綻しない）。
 *  - 真の MIP/MinIP（`setBlendModeToMaximumIntensity/MinimumIntensity`）。
 *  - クリップは `vtkImageCropFilter`（imageData を extent 切り出し）で**ライブ**適用（クリッピングシェーダ非使用＝クラッシュ回避）。
 *
 * vtk.js の型宣言が無いモジュールは `viewer/vtkModules.d.ts` で ambient 宣言している（any 扱い）。
 */
import { rescaleValueSpaceState } from "./viewValueScale";
import { minWindowWidth } from "./voiFunction";
import type { UserLut } from "./lutProfile";
import { ctfPoints3D, ctfPointsTone, otfPoints3D, presetToUserLut } from "./lutProfile";
import { volumeToneNodes, type ToneRender } from "./toneCurve";
import { cache } from "@cornerstonejs/core";
import vtkImageData from "@kitware/vtk.js/Common/DataModel/ImageData";
import vtkPlane from "@kitware/vtk.js/Common/DataModel/Plane";
import vtkDataArray from "@kitware/vtk.js/Common/Core/DataArray";
import vtkGenericRenderWindow from "@kitware/vtk.js/Rendering/Misc/GenericRenderWindow";
import vtkVolume from "@kitware/vtk.js/Rendering/Core/Volume";
import vtkVolumeMapper from "@kitware/vtk.js/Rendering/Core/VolumeMapper";
import vtkColorTransferFunction from "@kitware/vtk.js/Rendering/Core/ColorTransferFunction";
import vtkPiecewiseFunction from "@kitware/vtk.js/Common/DataModel/PiecewiseFunction";
// カメラがボリュームの中にあるとき（内視鏡）に、描画が画面の一部だけになる vtk.js の不具合を避ける（読み込むだけで効く）。
import "./vtkInsideVolumeFix";
import vtkInteractorStyleManipulator from "@kitware/vtk.js/Interaction/Style/InteractorStyleManipulator";
import vtkMouseCameraTrackballRotateManipulator from "@kitware/vtk.js/Interaction/Manipulators/MouseCameraTrackballRotateManipulator";
import vtkMouseCameraTrackballPanManipulator from "@kitware/vtk.js/Interaction/Manipulators/MouseCameraTrackballPanManipulator";
import vtkMouseCameraTrackballZoomManipulator from "@kitware/vtk.js/Interaction/Manipulators/MouseCameraTrackballZoomManipulator";
import vtkMouseRangeManipulator from "@kitware/vtk.js/Interaction/Manipulators/MouseRangeManipulator";
import vtkGestureCameraManipulator from "@kitware/vtk.js/Interaction/Manipulators/GestureCameraManipulator";
import vtkImageCropFilter from "@kitware/vtk.js/Filters/General/ImageCropFilter";
import vtkWidgetManager from "@kitware/vtk.js/Widgets/Core/WidgetManager";
import vtkImageCroppingWidget from "@kitware/vtk.js/Widgets/Widgets3D/ImageCroppingWidget";
import vtkOrientationMarkerWidget from "@kitware/vtk.js/Interaction/Widgets/OrientationMarkerWidget";
import vtkAnnotatedCubeActor from "@kitware/vtk.js/Rendering/Core/AnnotatedCubeActor";
import { Corners as OrientationCorners } from "@kitware/vtk.js/Interaction/Widgets/OrientationMarkerWidget/Constants";
import { parseViewportPreset } from "./vrPreset";
import { createOrthoSlices, type OrthoSlices } from "./vtkOrthoSlices";
import type { SectionFusion } from "./mprFusionLayer";
import { createSlabView } from "./vtkSlab";
import {
  depthAlongView,
  pickSlabPoint,
  spinStep,
  targetForDepth,
  translateCameraTo,
  type SpinOptions,
  type SpinState,
} from "./slabGeometry";
import { snapCamera, type SnapKind } from "./cameraSnap";
import { cameraFromView, validateClipPlanes, type ClipPlaneInput, type ViewRequest } from "./viewer3dCamera";
import { geomFromImageData, worldToVoxel } from "./labelVolume";
import { boxFromContinuousPlanes, boxFromGeom, boxToContinuousPlanes, boxToExtent, type BoxExtent, type ContinuousPlanes, type PatientBox } from "./patientBox";
import { extentWithoutBorder } from "./savedBox";
import { bytesPerVoxelOf, isValidSigmaMm, runSmoothing, smoothingFits } from "./volumeSmoothing";
import { getAppliedVolumeMaxMb } from "./volumeMemory";
import { makeUnprojector } from "../viewer3d/measure3d";
import { pickMipPoint } from "./mipPick";
import { defaultSlabThickness, type SlabProjection } from "./slabPresets";
import actorRotateManipulator from "./actorRotateManipulator";
import { cubeFaceLabels, type OrientationScheme } from "./orientationScheme";
import { STILL_MS_STORAGE_KEY, interactionScaleForQuality, type RenderQuality } from "./renderEnv";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** {@link VtkVolumeView.getRenderStats} の値。 */
export interface VtkRenderStats {
  stillMs: number;
  interactionScale: number;
  smallViewport: boolean;
  quality: RenderQuality;
}

/** レンダリングモード。 */
/** SURFACE: ボリュームを描かず、シーンの物体（面・3D ROI・STL など）だけを見る（回転は VR と同じ）。 */
export type VtkRenderMode = "VR" | "MIP" | "MINIP" | "ORTHO" | "SLAB" | "SURFACE";

/** SLAB モード（Slab MIP）のパラメータ。厚みは全幅 mm。スラブ中心は常に回転中心（焦点）。 */
export interface VtkSlabParams {
  thicknessMm: number;
  projection: SlabProjection;
}

/** SLAB の現在値。depthMm = ボリューム中心から回転中心までの現在の視線方向の距離、center = 回転中心（LPS mm）。 */
export interface VtkSlabState extends VtkSlabParams {
  depthMm: number;
  maxDepthMm: number;
  center: [number, number, number];
}

/** 不透明度カーブ点（value=HU/SUV, opacity=0..1）。 */
export interface VtkOpacityPoint {
  value: number;
  opacity: number;
}

/** 表示状態（Info オーバーレイ表示・Representation State の取得/適用に使う）。 */
export interface VtkViewState {
  position: [number, number, number];
  focalPoint: [number, number, number];
  viewUp: [number, number, number];
  parallelScale: number;
  /** 視線方向から算出した方位角/仰角（度・表示用）。 */
  azimuth: number;
  elevation: number;
  center: number;
  width: number;
  mode: VtkRenderMode;
}

/** Cinematic（lit-VR）パラメータ。 */
export interface VtkCinematicParams {
  /** 陰影（shade）ON/OFF。 */
  enabled: boolean;
  ambient: number;
  diffuse: number;
  specular: number;
  specularPower: number;
  /** 勾配不透明度（境界を強調）ON/OFF。 */
  gradientOpacity: boolean;
  gradientOpacityMin: number;
  gradientOpacityMax: number;
  // ── シネマティック（WebGL2 VolumeMapper の散乱/大域照明。旧 LWJGL パストレーサのリアルタイム近似）──
  /** 不透明度勾配から法線を計算（サーフェス的な陰影＝あの質感の要）。 */
  computeNormalFromOpacity: boolean;
  /** ボリューム散乱ブレンド（0..1・ソフトシャドウ/散乱）。0=陰影のみ。 */
  scattering: number;
  /** 大域照明の到達距離（0..1）。 */
  giReach: number;
  /** 位相関数の異方性（-1..1・正=前方散乱）。 */
  anisotropy: number;
  /** ローカル・アンビエントオクルージョン（クレバスの陰）ON/OFF。 */
  ambientOcclusion: boolean;
}

/** {@link VtkVolumeView.applyCamera} の入力。 */
export interface ApplyCameraRequest {
  direction: [number, number, number];
  up: [number, number, number];
  focalPoint: [number, number, number];
  /** 省略時は今の距離。 */
  distanceMm?: number;
  projection?: "perspective" | "parallel";
  /** 平行投影のとき、画面の縦半分に写る長さ（mm）。 */
  parallelScaleMm?: number;
}

export type ApplyCameraResult =
  | { ok: true; applied: { direction: [number, number, number]; up: [number, number, number]; right: [number, number, number] } }
  | { ok: false; reason: string };

/** pure-vtk 3D ビューのコントローラ。 */
/** 平滑化の状態（{@link VtkVolumeView.getSmoothing}）。 */
export interface VtkSmoothingState {
  /** いま要求している σ（mm）。0 は平滑化なし。 */
  sigmaMm: number;
  computing: boolean;
  /** 計算の進み具合（0〜1）。 */
  progress: number;
  /** 適用できなかった理由（メモリ不足など）。なければ undefined。 */
  unavailable?: { reason: "memory" | "failed"; neededMb?: number };
}

export interface VtkVolumeView {
  setMode(mode: VtkRenderMode): void;
  setWindowLevel(center: number, width: number): void;
  /** Ortho モードの各軸スライス位置（0..1 の割合）。 */
  setOrthoPositions(fx: number, fy: number, fz: number): void;
  /** Ortho の 3 面に重ねるシリーズ（null で外す）。 */
  setOrthoFusion(fusion: SectionFusion | null): void;
  /** SLAB モードのパラメータ（指定フィールドのみ）。 */
  setSlab(params: Partial<VtkSlabParams>): void;
  /** 現在の SLAB 状態（回転中心・深さ・可動域を含む）。 */
  getSlab(): VtkSlabState;
  /** 回転中心（＝スラブ中心）を視線方向へ動かし、深さを mm にする（Shift+ホイールと同じ）。 */
  setSlabDepth(mm: number): void;
  /** 回転中心を world 点へ（カメラを平行移動。向き・ズームは不変）。 */
  setRotationCenter(p: [number, number, number]): void;
  /** 回転中心をボリューム中心へ戻す。 */
  centerRotation(): void;
  /**
   * SLAB のダブルクリック中心指定。CSS 座標のレイ上でスラブ内の MIP=最大/MinIP=最小の深さ（AvgIP は中心面）を
   * 回転中心にする。移動したら true。
   */
  pickSlabCenterAt(cssX: number, cssY: number, cssWidth: number, cssHeight: number): boolean;
  /**
   * CSS 座標の視線上で最も明るい所（患者 LPS mm）。今の窓で黒になる所・ボリュームの外は null。カメラは動かさない。
   * 同じ明るさの区間が複数あれば `near` に近いほう。
   */
  pickMipPointAt(
    cssX: number,
    cssY: number,
    cssWidth: number,
    cssHeight: number,
    near: [number, number, number] | null,
  ): [number, number, number] | null;
  /** 回転中心まわりの自動回転シネ。マウス押下・モード切替で止まる。 */
  startSpin(opts: SpinOptions): void;
  stopSpin(): void;
  isSpinning(): boolean;
  /** 向きスナップ（全モード）。焦点・距離・ズームは保持。Actor 回転の蓄積もリセット。 */
  snapOrientation(kind: SnapKind, flip?: boolean): void;
  /**
   * 視点を患者座標（LPS mm）の視線・上・注視点で当てる（向きスナップの一般化）。Actor 回転の蓄積もリセット。
   * `distanceMm` を省略すると今の距離を保つ。`projection` を省略すると今の投影のまま。
   * 不正な入力は理由つきで拒否し、何も変えない。
   */
  applyCamera(req: ApplyCameraRequest): ApplyCameraResult;
  /**
   * 任意平面のクリップ（ボリュームだけ。最大 6 枚）。**法線の向く側を残す**。`[]` で全部消す。
   * クロップ箱（`setClipEnabled`）とは独立で、両方効く。不正な入力は理由つきで拒否し、何も変えない。
   */
  setClipPlanes(planes: readonly ClipPlaneInput[]): { ok: true } | { ok: false; reason: string };
  /** 今の任意クリップ面（法線は正規化済み）。 */
  getClipPlanes(): { origin: [number, number, number]; normal: [number, number, number] }[];
  /** 背景色（0..1 の RGB）。 */
  setBackground(rgb: [number, number, number]): void;
  /**
   * 3D の画質。auto=ドラッグ中は縮小して描き、止めたら精細に戻す。full=常に精細。
   * 静止時の画質は auto でも full でも変わらない。
   */
  setRenderQuality(q: RenderQuality): void;
  /**
   * 描画の実測。stillMs=静止 1 フレームの時間、interactionScale・smallViewport=いま vtk が使っている縮小の倍率と状態。
   * vtk の view node が取れない（vtk の版が変わった）か、静止時間が測れていなければ null。
   */
  getRenderStats(): VtkRenderStats | null;
  /** 色 LUT（256 の r/g/b 0..255）を適用。null でグレースケールへ。 */
  setColorLut(lut: { r: number[]; g: number[]; b: number[] } | null): void;
  /** VR プリセット（cornerstone VIEWPORT_PRESETS 名）を適用。null で解除（グレースケール/W-L へ）。
   *  opts.shading === false なら陰影（Cinematic の 5 項目）は触らない。省略時はプリセットの陰影も当てる。 */
  applyPreset(name: string | null, opts?: { shading?: boolean }): void;
  /** 不透明度カーブ（HU 点）を適用。null でモード既定へ。 */
  setOpacityPoints(points: VtkOpacityPoint[] | null): void;
  /**
   * 自作 LUT（色帯＋プロファイル）を色関数・不透明度関数として適用する（絶対値の LUT。相対値は呼び出し側で換算済み）。
   * VR プリセットと同じく「W/L では上書きしない」状態になる。null で解除（グレースケール／W-L／モード既定へ戻る）。
   */
  setUserLut(lut: UserLut | null): void;
  /** いま効いている LUT（VR プリセット・自作 LUT のどちらでも。無ければ null）。LUT 設定を開いたとき、これから編集を始める。 */
  getUserLut(): UserLut | null;
  /**
   * 不透明度カーブ全体を一律スケール（0..1、既定 1=無効）。VR プリセット適用中は無効。
   * 仮想内視鏡 fly-through 中に生ボリュームを減光し、マスク由来のセグメンテーション表面を
   * 見せるために使う（`viewer3d/scene3d.ts` の `startEndoscopy`）。
   */
  setOpacityScale(factor: number): void;
  /** クリップ箱（ドラッグ可能）ON/OFF。 */
  setClipEnabled(on: boolean): void;
  /** 向きギズモ（患者 LPS ラベル付き AnnotatedCube）ON/OFF。既定 ON。 */
  setAxesEnabled(on: boolean): void;
  /**
   * 平行投影 ON/OFF（既定 OFF＝透視）。描画環境の自己診断が、透視の拡大を除いて mm の扱いだけを測るために使う。
   * 視野は今の対象全体に合わせ直す。
   */
  setParallelProjection(on: boolean): void;
  /**
   * 現在の色 TF＋不透明度 TF を data レンジ全体で 256×4 RGBA に焼き込む（W/L・LUT・不透明度カーブを反映）。
   * Cinematic v2 パストレーサ（`viewer/cinematicPathTracer.ts`）の LUT テクスチャ用。
   */
  getLut256(): Uint8Array;
  /**
   * 不透明度の単位長さ（mm。vtk の `scalarOpacityUnitDistance`）。「この長さを通り抜けたときの不透明度が不透明度カーブの値」。
   * パストレーサの歩幅の補正の基準。読めなければ 1.0（vtk の既定）。
   */
  getOpacityUnitDistance(): number;
  /** 点を拾うための、いまの描画の設定（`viewer3d/volumePick.ts`）とクロップ箱。 */
  /** クロップ箱を index extent で直接置く（実機検査用）。 */
  setCropExtentForTest(extent: number[]): void;
  /** ハンドルのドラッグと同じ所（ウィジェットの面の値）へ書く（実機検査用。マウスでは掴めるかが安定しないため）。 */
  setHandlePlanesForTest(planes: number[]): void;
  getPickState(): { model: import("../viewer3d/volumePick").PickModel; clipExtent: number[] };
  resetView(): void;
  resize(): void;
  render(): void;
  /** scalar 値域 [min,max]。 */
  getScalarRange(): [number, number];
  /**
   * 呼び出し側が imageData のスカラーを**同じ配列の入れ替えで**換算し直したあと（値の空間が `ratio` 倍になったあと）に呼ぶ。
   * 範囲を取り直し、W/L・不透明度の点・勾配不透明度を同じ倍率で換算する（見た目は変わらず数値だけ新しい単位になる）。
   * 絶対値の LUT・VR プリセットは値の意味が変わるので外す（戻り値 true）。視点・クリップ・モードには触れない。
   */
  rescaleValues(ratio: number): { droppedLut: boolean };
  /**
   * 同じ格子のまま、画素の配列だけを別の時相のものに入れ替える。窓・プリセット・利用者の LUT・不透明度・向きは保つ
   * （値の空間は変わらない。換算する `rescaleValues` と違い、LUT を外さない）。値域だけ取り直す。
   */
  replaceScalars(values: ArrayLike<number>): void;
  /**
   * いまの 3D の描画を PNG にする（動画の 1 コマ）。描画の直後に同じタスクで canvas を読む（vtk の captureImages）ので、
   * `preserveDrawingBuffer` は要らない。長辺が `maxLongSide` を超えるときは縮める。取れなければ null。
   * 写るのは vtk の canvas だけ（文字・患者情報は DOM なので入らない）。パストレースの別 canvas は写らない。
   */
  captureFrame(opts?: { maxLongSide?: number }): Promise<Uint8Array | null>;
  /**
   * 平滑化（表示だけ）。σ（mm）でガウス平滑化したコピーを作り、VR・MIP・MINIP の入力にだけ使う。
   * 元の `imageData` の画素・切り取り・計測は変わらない。0 で元に戻す。値が不正なら false。
   * 計算は非同期（`getSmoothing().computing`）。メモリが足りなければ `unavailable` を立てて適用しない。
   */
  setSmoothing(sigmaMm: number): boolean;
  /** 計算中の平滑化を中止し、直前に表示していた状態へ戻す（切り取りで古くなっていれば 0）。 */
  cancelSmoothing(): void;
  /** 切り取りや値の換算で元の画素が変わったあと、平滑化したコピーを作り直す。0 のときは何もしない。 */
  refreshSmoothing(): void;
  getSmoothing(): VtkSmoothingState;
  onSmoothingChanged(cb: () => void): () => void;
  /** 描画（マッパー）の入力の、指定範囲（index extent）の平均と標準偏差。検査用。 */
  getMapperInputStats(extent: [number, number, number, number, number, number]): { mean: number; std: number; smoothed: boolean } | null;
  /**
   * シーン重畳用: 内部 vtk renderer / render 関数 / 表示 imageData を返す。
   * mesh・3D ROI 表面アクターを同一 LPS シーンへ `renderer.addActor` するために使う（`viewer3d/scene3d.ts`）。
   */
  getSceneParts(): { renderer: Any; render: () => void; imageData: Any; volumeActor?: Any };
  /**
   * クロップ箱（index extent [i0,i1,j0,j1,k0,k1]）変化を購読する。
   * 埋め込み(embedded)な mesh/3D ROI をボリュームと同じ範囲でカットするのに使う（`viewer3d/scene3d.ts`）。
   * 登録直後に現在値で 1 回コールバックする。戻り値で購読解除。
   */
  subscribeClip(cb: (extent: number[]) => void): () => void;
  /** 切り抜きの箱（患者座標 LPS mm）。入れていなければボリューム全体。幾何が読めなければ null。 */
  getClipBox(): PatientBox | null;
  /** 箱を入れる。表せない箱（ボリュームの外・軸が揃わない・大きさが 0 以下）は変えずに理由を返す。 */
  setClipBox(box: PatientBox): BoxExtent;
  /** 縁の一定値の帯を落とした箱。帯が無ければ全体の箱で、`trimmed` は偽。 */
  autoCropBox(): { box: PatientBox; trimmed: boolean } | null;
  /** ボクセル間隔（画像の 3 軸・mm）。 */
  getVoxelSpacing(): [number, number, number] | null;
  resetClipBox(): void;
  /** 箱の変化（数値・ハンドルのドラッグ・全体に戻す）を購読する。登録直後に 1 回呼ぶ。 */
  subscribeClipBox(cb: (box: PatientBox) => void): () => void;
  /** 現在の表示状態を取得（Info オーバーレイ・Representation State 用）。 */
  getState(): VtkViewState;
  /** 表示状態を適用（指定フィールドのみ反映）。camera/W-L/モードを再現。 */
  applyState(state: Partial<VtkViewState>): void;
  /** 初期向きから azimuth/elevation/roll（度）だけ回転して向きを再現。pan/zoom は据置。 */
  applyOrientation(azimuth: number, elevation: number, roll: number): void;
  /** カメラ操作終了・W/L 変更・モード変更などの状態変化を購読（Info オーバーレイの更新用）。 */
  onStateChanged(cb: () => void): () => void;
  /** Cinematic（lit-VR）パラメータを適用。 */
  setCinematic(params: VtkCinematicParams): void;
  /** 現在の Cinematic パラメータを取得。 */
  getCinematic(): VtkCinematicParams;
  /** 左ドラッグ回転モード: "camera"（カメラ周回）/ "actor"（カメラ固定・被写体回転）。既定=actor。 */
  setRotateMode(mode: "camera" | "actor"): void;
  getRotateMode(): "camera" | "actor";
  destroy(): void;
}

/**
 * Cornerstone のキャッシュ volume から、**scalar を pointData に持つ独立した `vtkImageData`** を組み立てる。
 * ⚠️ cornerstone の streaming volume の `imageData` は scalar を vtk pointData に持たない（voxelManager が別管理）ため、
 * それをそのまま vtk フィルタ/mapper に渡すと「No scalars from input」になる。ここで scalar 配列＋幾何から作り直す。
 * 幾何（dimensions/spacing/origin/direction）は cornerstone の imageData から取得（＝実画像空間で一致）。
 */
export function vtkImageDataFromVolume(volumeId: string): Any | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const vol = cache.getVolume(volumeId) as any;
    if (!vol) return null;
    const src = vol.imageData;
    const dims = (src?.getDimensions?.() ?? vol.dimensions) as number[] | undefined;
    const spacing = (src?.getSpacing?.() ?? vol.spacing) as number[] | undefined;
    const origin = (src?.getOrigin?.() ?? vol.origin) as number[] | undefined;
    const direction = (src?.getDirection?.() ?? vol.direction) as number[] | undefined;
    const scalarArray: ArrayLike<number> | undefined =
      vol.voxelManager?.getCompleteScalarDataArray?.() ?? vol.scalarData;
    if (!dims || !spacing || !origin || !scalarArray || !scalarArray.length) return null;

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const id: Any = vtkImageData.newInstance();
    id.setDimensions(dims); // vtk セッターは配列/spread 両対応
    id.setSpacing(spacing);
    id.setOrigin(origin);
    if (direction && direction.length === 9) id.setDirection(Float32Array.from(direction));
    const scalars = vtkDataArray.newInstance({
      numberOfComponents: 1,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      values: scalarArray as any,
    });
    id.getPointData().setScalars(scalars);
    return id;
  } catch {
    return null;
  }
}

/**
 * クリップ箱ハンドルを type 別に着色する（面=黄 / 辺=シアン / 角=青）。
 * ハンドルは `color`（スカラー）mixin なので、各ハンドル state にスカラー値を割り当て、
 * グリフマッパーの LUT でそのスカラー→RGB にマップする（vtkColorTransferFunction）。
 */
function styleClipHandles(widget: Any, viewWidget: Any): void {
  try {
    const st = widget.getWidgetState();
    const setColors = (label: string, scalar: number) => {
      const states = st.getStatesWithLabel(label);
      if (Array.isArray(states)) states.forEach((s: Any) => s.setColor?.(scalar));
    };
    setColors("faces", 0.0); // 面中心 → 黄
    setColors("edges", 0.5); // 辺中心 → シアン
    setColors("corners", 1.0); // 角 → 青

    const ctf = vtkColorTransferFunction.newInstance();
    ctf.addRGBPoint(0.0, 1, 1, 0); // 黄
    ctf.addRGBPoint(0.5, 0, 1, 1); // シアン
    ctf.addRGBPoint(1.0, 0, 0, 1); // 青

    // 球ハンドル代表（getNestedProps()[0]）のグリフマッパーへ LUT を適用（アウトラインには触れない）。
    const reps = viewWidget.getNestedProps?.() ?? [];
    const handleRep = reps[0];
    const actors = handleRep?.getActors?.() ?? [];
    actors.forEach((actor: Any) => {
      const m = actor.getMapper?.();
      if (m?.setLookupTable) {
        m.setLookupTable(ctf);
        m.setUseLookupTableScalarRange?.(true);
        m.setScalarRange?.(0, 1);
      }
    });
  } catch {
    /* ignore */
  }
}

/** パース済み VR プリセット（色 TF・不透明度・陰影パラメータ）。 */

/** imageData の scalar 値域。 */
function scalarRangeOf(imageData: Any): [number, number] {
  try {
    const r = imageData.getPointData().getScalars().getRange();
    if (Array.isArray(r) && r.length >= 2 && r[1] > r[0]) return [r[0], r[1]];
  } catch {
    /* ignore */
  }
  return [0, 1];
}

/** グレースケール色 TF を [lo,hi] に設定。 */
function setGrayscale(ctf: Any, lo: number, hi: number): void {
  ctf.removeAllPoints();
  ctf.addRGBPoint(lo, 0, 0, 0);
  ctf.addRGBPoint(hi, 1, 1, 1);
}

/** LUT（r/g/b 各 256）を色 TF に設定（[lo,hi] に等間隔マップ）。 */
function setLutColor(ctf: Any, lut: { r: number[]; g: number[]; b: number[] }, lo: number, hi: number): void {
  ctf.removeAllPoints();
  const n = Math.min(lut.r.length, lut.g.length, lut.b.length);
  const denom = n > 1 ? n - 1 : 1;
  for (let i = 0; i < n; i++) {
    const v = lo + ((hi - lo) * i) / denom;
    ctf.addRGBPoint(v, lut.r[i] / 255, lut.g[i] / 255, lut.b[i] / 255);
  }
}

/** モード既定の不透明度を otf に設定（W/L の [lo,hi] を基準）。scale（既定 1）で全点の opacity を一律減衰。 */
function setModeOpacity(
  otf: Any,
  mode: VtkRenderMode,
  lo: number,
  hi: number,
  range: [number, number],
  scale = 1,
): void {
  otf.removeAllPoints();
  const [mn, mx] = range;
  const s = (v: number) => Math.max(0, Math.min(1, v * scale));
  if (mode === "MINIP") {
    // 体外空気/背景（最小近傍）を透過し、その上を不透明に（真っ暗回避）。
    const span = mx - mn || 1;
    otf.addPoint(mn, 0);
    otf.addPoint(mn + span * 0.02, 0);
    otf.addPoint(mn + span * 0.05, s(1));
    otf.addPoint(mx, s(1));
  } else if (mode === "MIP") {
    // MIP: 全域不透明（最大値投影を素直に見せる。輝度は色 TF の W/L で）。
    otf.addPoint(mn, s(1));
    otf.addPoint(mx, s(1));
  } else {
    // VR: W/L 窓で 0→0.9 に立ち上げる（下は透明、上は不透明）ランプ。
    otf.addPoint(lo, 0);
    otf.addPoint((lo + hi) / 2, s(0.15));
    otf.addPoint(hi, s(0.9));
  }
}

/**
 * WebGL コンテキストが取得できなかった（`canvas.getContext()` が null）ときに投げる。
 * ⚠️ vtk.js は `get3DContext()` の結果を無検査で `new Proxy(result, handler)` に渡すため、
 * 取得失敗時は `TypeError: Cannot create proxy with a non-object as target or handler` という
 * 原因の分からない例外になる。ここで捕まえて「コンテキスト枯渇/GPU 喪失」だと分かる形にする。
 */
export class WebGLContextUnavailableError extends Error {
  constructor(cause?: unknown) {
    super(`WebGL context unavailable${cause ? `: ${String(cause)}` : ""}`);
    this.name = "WebGLContextUnavailableError";
  }
}

/** 例外が「WebGL コンテキストを取れなかった」由来か（vtk.js の Proxy TypeError も含む）。 */
export function isWebGLContextUnavailable(e: unknown): boolean {
  if (e instanceof WebGLContextUnavailableError) return true;
  const m = e instanceof Error ? e.message : String(e ?? "");
  return /Cannot create proxy with a non-object/i.test(m);
}

/**
 * ⚠️ WebGL コンテキストを**明示的に破棄**する。
 * vtk.js の `deleteGLContext()` は内部カウンタを減らすだけで `WEBGL_lose_context` を呼ばない。
 * canvas が GC されるまで実コンテキストが生き残るため、3D ビューアの開閉を繰り返すと
 * ブラウザ/Electron のコンテキスト上限（Chromium: 16/renderer）に達し、
 * 「古いコンテキストが強制ロスト＝白画面」→「`getContext()` が null＝上記 Proxy TypeError」になる。
 */
function forceLoseContext(glLike: Any): void {
  try {
    const gl = glLike?.__getUnderlyingContext?.() ?? glLike;
    gl?.getExtension?.("WEBGL_lose_context")?.loseContext?.();
  } catch {
    /* ignore */
  }
}

export function createVtkVolumeView(
  container: HTMLDivElement,
  imageData: Any,
  opts: {
    mode: VtkRenderMode;
    /** 画像が指定する階調（SIGMOID・VOI LUT）。色の LUT・プリセットを当てていない間の濃淡に使う。 */
    tone?: ToneRender | null;
    center: number;
    width: number;
    scheme?: OrientationScheme;
    /** 利用者が右ドラッグで窓を動かしたとき（窓の出自を「手動」にする）。 */
    onWindowDrag?: () => void;
  },
): VtkVolumeView {
  let range = scalarRangeOf(imageData);

  // ── レンダーウィンドウ（オンスクリーン＋本物の interactor）──
  const grw = vtkGenericRenderWindow.newInstance({ background: [0, 0, 0] });
  try {
    grw.setContainer(container);
  } catch (e) {
    try {
      grw.delete();
    } catch {
      /* ignore */
    }
    if (isWebGLContextUnavailable(e)) throw new WebGLContextUnavailableError(e);
    throw e;
  }
  const renderer = grw.getRenderer();
  const renderWindow = grw.getRenderWindow();
  const interactor = renderWindow.getInteractor();
  // interactor style（回転/Pan/Zoom/W-L の割当）は applyWL・ortho 定義後に manipulator で設定する（下記）。

  // ── クロップフィルタ（imageData → crop → mapper）──
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const cropFilter: Any = vtkImageCropFilter.newInstance();
  cropFilter.setInputData(imageData);
  // クロップ箱（index extent）変化の購読者（埋め込み mesh/ROI をボリュームと一緒にカットするため）。
  const clipListeners = new Set<(ext: number[]) => void>();
  let currentClipExtent: number[] = (imageData.getExtent() as number[]).slice();
  // クロップ範囲を全域/任意 extent に設定するヘルパー（vtk の可変長シグネチャを緩く扱う）。
  const setCropExtent = (ext: number[]) => {
    try {
      if (ext.length === 6) cropFilter.setCroppingPlanes(ext[0], ext[1], ext[2], ext[3], ext[4], ext[5]);
    } catch {
      /* ignore */
    }
    if (ext.length === 6) {
      currentClipExtent = ext.slice();
      clipListeners.forEach((l) => {
        try {
          l(currentClipExtent);
        } catch {
          /* ignore */
        }
      });
    }
  };
  setCropExtent(imageData.getExtent());

  // ── ボリューム（mapper + actor + TF）──
  const mapper = vtkVolumeMapper.newInstance();
  mapper.setInputConnection(cropFilter.getOutputPort());
  const sp = imageData.getSpacing?.() ?? [1, 1, 1];
  const fine = Math.min(sp[0], sp[1], sp[2]) || 1;
  mapper.setSampleDistance(fine);
  mapper.setMaximumSamplesPerRay(8000);

  const actor = vtkVolume.newInstance();
  actor.setMapper(mapper);
  const ctf = vtkColorTransferFunction.newInstance();
  const otf = vtkPiecewiseFunction.newInstance();
  const prop = actor.getProperty();
  prop.setRGBTransferFunction(0, ctf);
  prop.setScalarOpacity(0, otf);
  prop.setInterpolationTypeToLinear();
  prop.setUseGradientOpacity?.(0, false);
  renderer.addVolume(actor);

  // ── クロップウィジェット（ドラッグ可能な箱）──
  const widgetManager = vtkWidgetManager.newInstance();
  widgetManager.setRenderer(renderer);
  const cropWidget = vtkImageCroppingWidget.newInstance();
  cropWidget.copyImageDataDescription(imageData);
  let clipViewWidget: Any = null;
  let clipSub: { unsubscribe?: () => void } | null = null;
  let clipEnabled = false;

  // ── 切り抜きの箱（患者座標）。数値でもドラッグでも、この 1 つを直す。null はボリューム全体 ──
  let clipBox: PatientBox | null = null;
  const boxListeners = new Set<(box: PatientBox) => void>();
  const currentBox = (): PatientBox | null => {
    if (clipBox) return clipBox;
    const geom = geomFromImageData(imageData);
    return geom ? boxFromGeom(geom, null) : null;
  };
  const emitBox = () => {
    const box = currentBox();
    if (box) boxListeners.forEach((l) => l(box));
  };
  /** 箱を入れた書き込みで返る通知では、箱を作り直さない（ボリュームの外の分が縮むため）。 */
  let writingWidget = false;
  let widgetPlanes = "";
  const writeWidget = (write: () => void) => {
    writingWidget = true;
    try {
      write();
      widgetPlanes = String(cropWidget.getWidgetState().getCroppingPlanes().getPlanes());
    } finally {
      writingWidget = false;
    }
  };
  const insideVolume = (planes: ReadonlyArray<number>, dims: ReadonlyArray<number>) =>
    planes.map((v, i) => Math.min(Math.max(v, 0), dims[i >> 1] - 1)) as ContinuousPlanes;
  const placeHandles = (box: PatientBox) => {
    const geom = geomFromImageData(imageData);
    const planes = geom ? boxToContinuousPlanes(box, geom) : null;
    if (!geom || !planes) return;
    const inside = insideVolume(planes, geom.dims);
    writeWidget(() => cropWidget.getWidgetState().getCroppingPlanes().setPlanes(inside));
  };
  const resetBox = () => {
    clipBox = null;
    setCropExtent(imageData.getExtent());
    writeWidget(() => cropWidget.copyImageDataDescription(imageData));
    emitBox();
  };

  // ── 状態 ──
  let mode: VtkRenderMode = opts.mode;
  let center = opts.center;
  let width = opts.width;
  let lut: { r: number[]; g: number[]; b: number[] } | null = null;
  let customOpacity: VtkOpacityPoint[] | null = null;
  let presetActive = false; // VR プリセット適用中は grayscale/W-L/opacity 既定で上書きしない
  let userLut: UserLut | null = null; // 自作 LUT・VR プリセットを LUT にしたもの（presetActive も真）
  // 全域不透明度の一律減衰（既定 1=無効）。仮想内視鏡 fly-through 中に生ボリュームを減光し、
  // マスク由来のセグメンテーション表面を見せるために使う（`fw/mask-driven-pipelines-gap-analysis.md` 課題#6）。
  let opacityScale = 1;

  const rebuildColor = () => {
    if (presetActive) return;
    const lo = center - width / 2;
    const hi = center + width / 2;
    const toneNodes = lut ? null : volumeToneNodes(opts.tone, center, width);
    if (lut) setLutColor(ctf, lut, lo, hi);
    else if (toneNodes) {
      ctf.removeAllPoints();
      for (let i = 0; i < toneNodes.length; i += 4) ctf.addRGBPoint(toneNodes[i], toneNodes[i + 1], toneNodes[i + 2], toneNodes[i + 3]);
    } else setGrayscale(ctf, lo, hi);
  };
  const rebuildOpacity = () => {
    if (presetActive) return;
    const lo = center - width / 2;
    const hi = center + width / 2;
    if (customOpacity && customOpacity.length) {
      otf.removeAllPoints();
      customOpacity
        .slice()
        .sort((a, b) => a.value - b.value)
        .forEach((p) => otf.addPoint(p.value, Math.max(0, Math.min(1, p.opacity * opacityScale))));
    } else {
      setModeOpacity(otf, mode, lo, hi, range, opacityScale);
    }
  };
  const rebuildUser = () => {
    if (!userLut) return;
    const [lo, hi] = range;
    if (mode === "VR") {
      // VR: 色 = 色帯、不透明度 = カーブ
      const c = ctfPoints3D(userLut, lo, hi);
      ctf.removeAllPoints();
      for (let i = 0; i < c.length; i += 4) ctf.addRGBPoint(c[i], c[i + 1], c[i + 2], c[i + 3]);
      const o = otfPoints3D(userLut, lo, hi);
      otf.removeAllPoints();
      for (let i = 0; i < o.length; i += 2) otf.addPoint(o[i], Math.max(0, Math.min(1, o[i + 1] * opacityScale)));
    } else {
      // MIP・MinIP・Ortho・Slab: 不透明度を持たない画像。カーブは階調（輝度の変換）として働き、変換後の値で色を引く（2D と同じ）。
      // 不透明度は各モードの従来の既定（MIP は全面不透明、MinIP は背景を透過）。
      const c = ctfPointsTone(userLut, lo, hi);
      ctf.removeAllPoints();
      for (let i = 0; i < c.length; i += 4) ctf.addRGBPoint(c[i], c[i + 1], c[i + 2], c[i + 3]);
      setModeOpacity(otf, mode, lo, hi, range, opacityScale);
    }
  };
  const applyBlend = () => {
    if (mode === "MIP") mapper.setBlendModeToMaximumIntensity();
    else if (mode === "MINIP") mapper.setBlendModeToMinimumIntensity();
    else mapper.setBlendModeToComposite();
  };

  let orthoRef: OrthoSlices | null = null;
  const render = () => {
    try {
      // 重ねた断面は、色・窓・画素が変わっていたら描く前に作り直す
      orthoRef?.sync();
      renderWindow.render();
    } catch {
      /* ignore */
    }
  };

  // Ortho（3 直交スライス）。初期は非表示。VR/MIP/MinIP と排他で表示切替。
  const ortho: OrthoSlices = createOrthoSlices(renderer, imageData, render, { center, width }, ctf);
  orthoRef = ortho;

  // SLAB（Slab MIP・カメラ固定スラブ）。初期は非表示。色 TF は volume と共有（W/L・LUT 追従）。
  const slabParams: VtkSlabParams = { thicknessMm: defaultSlabThickness("MIP"), projection: "MIP" };
  const slab = createSlabView(renderer, imageData, ctf, render, {
    thicknessMm: slabParams.thicknessMm,
    projection: slabParams.projection,
  });
  // SLAB 中は平行投影を強制（スラブ厚が画面全域で一定の意味を持つように）。抜けるとき元へ戻す。
  let parallelBeforeSlab: boolean | null = null;
  // 自動回転シネ（requestAnimationFrame）。
  let spinRaf = 0;
  const stopSpinLoop = (): boolean => {
    if (!spinRaf) return false;
    cancelAnimationFrame(spinRaf);
    spinRaf = 0;
    return true;
  };

  // 状態変化の通知（Info オーバーレイ更新用）。
  const stateListeners = new Set<() => void>();
  const notifyState = () => {
    stateListeners.forEach((cb) => {
      try {
        cb();
      } catch {
        /* ignore */
      }
    });
  };

  // W/L の内部適用（public setWindowLevel と右ドラッグ manipulator の両方から使う）。
  const applyWL = (c: number, w: number) => {
    center = c;
    width = Math.max(minWindowWidth(c), w);
    rebuildColor();
    rebuildOpacity();
    ortho.setWindowLevel(center, width);
    render();
    notifyState();
  };

  const dragWL = (c: number, w: number) => {
    opts.onWindowDrag?.();
    applyWL(c, w);
  };

  // マウスマニピュレータの張り替え（interactor 割当節で実体を代入。applyMode から SLAB 切替時に呼ぶ）。
  let installManipulators: (() => void) | null = null;

  // モード切替（setMode と applyState で共用）。render/notify は呼び元で行う。
  const applyMode = (next: VtkRenderMode) => {
    if (stopSpinLoop()) notifyState();
    mode = next;
    customOpacity = null;
    const isOrtho = next === "ORTHO";
    const isSlab = next === "SLAB";
    const isSurface = next === "SURFACE";
    try {
      actor.setVisibility(!isOrtho && !isSlab && !isSurface);
    } catch {
      /* ignore */
    }
    ortho.setVisible(isOrtho);
    try {
      const cam: Any = renderer.getActiveCamera();
      if (isSlab && parallelBeforeSlab === null) {
        parallelBeforeSlab = !!cam.getParallelProjection();
        cam.setParallelProjection(true);
      } else if (!isSlab && parallelBeforeSlab !== null) {
        cam.setParallelProjection(parallelBeforeSlab);
        parallelBeforeSlab = null;
      }
    } catch {
      /* ignore */
    }
    slab.setVisible(isSlab);
    // 自作 LUT はモードを変えても外さない（モードごとの意味 — VR は色＋不透明度、他は階調＋色 — で組み直す）
    rebuildUser();
    // SLAB は回転=カメラ周回に固定（Actor 回転だとスラブ面とボリュームの幾何がずれる）。
    installManipulators?.();
    if (isSlab) {
      // 色は共有 TF（rebuildColor 済み）。不透明度 TF・ブレンドは volume 非表示なので触らない。
    } else if (isOrtho) {
      ortho.setWindowLevel(center, width);
    } else {
      applyBlend();
      rebuildOpacity();
    }
  };

  // Cinematic（lit-VR）。既定は無効（従来の VR と同じ見た目）。
  let cinematic: VtkCinematicParams = {
    enabled: false,
    ambient: 0.2,
    diffuse: 0.7,
    specular: 0.3,
    specularPower: 8,
    gradientOpacity: false,
    gradientOpacityMin: 0,
    gradientOpacityMax: Math.max(1, (range[1] - range[0]) * 0.25),
    // 有効化時の既定＝軟部/骨のシネマティックに寄せた値。
    computeNormalFromOpacity: true,
    scattering: 0.6,
    giReach: 0.4,
    anisotropy: 0.3,
    ambientOcclusion: true,
  };
  const applyCinematic = () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const p: Any = actor.getProperty();
    const on = cinematic.enabled;
    try {
      p.setShade(on);
      p.setAmbient(cinematic.ambient);
      p.setDiffuse(cinematic.diffuse);
      p.setSpecular(cinematic.specular);
      p.setSpecularPower(cinematic.specularPower);
      p.setUseGradientOpacity(0, cinematic.gradientOpacity);
      if (cinematic.gradientOpacity) {
        p.setGradientOpacityMinimumValue(0, cinematic.gradientOpacityMin);
        p.setGradientOpacityMaximumValue(0, cinematic.gradientOpacityMax);
        p.setGradientOpacityMinimumOpacity(0, 0);
        p.setGradientOpacityMaximumOpacity(0, 1);
      }
    } catch {
      /* ignore */
    }
    // ── シネマティック散乱（WebGL2 VolumeMapper）: ソフトシャドウ＋大域照明＋AO ──
    // 有効時のみ ON。無効時は 0/false に戻して従来の VR に戻す。散乱は COMPOSITE(VR) でのみ効く。
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const m: Any = mapper;
    try {
      m.setComputeNormalFromOpacity?.(on && cinematic.computeNormalFromOpacity);
      m.setVolumetricScatteringBlending?.(on ? cinematic.scattering : 0);
      m.setGlobalIlluminationReach?.(on ? cinematic.giReach : 0);
      m.setAnisotropy?.(on ? cinematic.anisotropy : 0);
      m.setLocalAmbientOcclusion?.(on && cinematic.ambientOcclusion);
      if (on && cinematic.ambientOcclusion) {
        m.setLAOKernelSize?.(15);
        m.setLAOKernelRadius?.(7);
      }
    } catch {
      /* 旧 vtk.js で散乱 API 非対応でも lit-VR は動作 */
    }
  };

  // 初期化。
  applyBlend();
  rebuildColor();
  rebuildOpacity();
  renderer.resetCamera();
  grw.resize();
  render();

  // ── 操作中の縮小描画 ──
  // vtk.js は操作中（interactor がアニメーション中）だけ、OpenGL 側 mapper の `_lastScale`（面積倍率）で
  // 縮小して描く。倍率の初期値は 1 なので、最初のドラッグは全解像度で走る。静止 1 フレームを測って初期値に渡す。
  // 触る非公開の値は `_lastScale` だけ（get / set で）。view node が取れなければ何もしない。
  const openGLRw = (): Any => {
    try {
      return (grw as Any).getApiSpecificRenderWindow?.() ?? null;
    } catch {
      return null;
    }
  };
  const volumeViewNode = (): Any => {
    try {
      return openGLRw()?.getViewNodeFor?.(mapper) ?? null;
    } catch {
      return null;
    }
  };
  /** 静止 1 フレームの時間（ms）。1×1 の readPixels で GPU の完了を待ち、3 回の中央値。測れなければ null。 */
  const measureStillMs = (): number | null => {
    try {
      const gl: WebGL2RenderingContext | null = openGLRw()?.getContext?.() ?? null;
      if (!gl) return null;
      const px = new Uint8Array(4);
      const times: number[] = [];
      for (let i = 0; i < 3; i++) {
        const t0 = performance.now();
        renderWindow.render();
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
        times.push(performance.now() - t0);
      }
      times.sort((a, b) => a - b);
      const med = times[1];
      return Number.isFinite(med) && med > 0 ? med : null;
    } catch {
      return null;
    }
  };
  let stillMs: number | null = null;
  let quality: RenderQuality = "auto";
  const applyInteractionScale = () => {
    const node = volumeViewNode();
    if (!node) return;
    if (quality === "full") {
      mapper.setAutoAdjustSampleDistances(false);
      mapper.setInitialInteractionScale(1);
      node.set({ _lastScale: 1 }, true);
    } else {
      mapper.setAutoAdjustSampleDistances(true);
      const rate = Number(interactor.getDesiredUpdateRate?.());
      mapper.setInitialInteractionScale(stillMs === null ? 1 : interactionScaleForQuality("auto", stillMs, rate));
      node.set({ _lastScale: 0 }, true); // 0 にすると次の描画で初期値から読み直す
    }
  };
  stillMs = measureStillMs();
  if (stillMs !== null) {
    try {
      localStorage.setItem(STILL_MS_STORAGE_KEY, JSON.stringify({ stillMs, at: Date.now() }));
    } catch {
      /* 設定画面の表示用。書けなくても描画には関係しない */
    }
  }
  applyInteractionScale();
  render();

  // ── interactor 割当（回転=左 / Pan=中 / Zoom=ホイール / W-L=右ドラッグ）──
  // pure vtk の TrackballCamera は右=ドリーで W/L が無いため、Manipulator で明示割当する。
  const iStyle = vtkInteractorStyleManipulator.newInstance();
  const panManip = vtkMouseCameraTrackballPanManipulator.newInstance({ button: 2 }); // 中ドラッグ=Pan
  // Zoom はホイールのみ（drag 無効）。scroll 判定は修飾キー一致を見るため control 等は付けない。
  const zoomManip = vtkMouseCameraTrackballZoomManipulator.newInstance({ scrollEnabled: true, dragEnabled: false });
  const wlManip = vtkMouseRangeManipulator.newInstance({ button: 3 }); // 右ドラッグ=W/L
  const rspan = range[1] - range[0] || 1;
  wlManip.setHorizontalListener(range[0], range[1], rspan / 500, () => center, (v: number) => dragWL(v, width)); // 左右=Level
  wlManip.setVerticalListener(minWindowWidth(center), rspan * 2, rspan / 500, () => width, (v: number) => dragWL(center, v)); // 上下=Window

  // 左ドラッグ回転: Camera（カメラが被写体を周回・focal を中心に固定）/ Actor（カメラ固定・被写体が回る）。既定=Actor。
  const volCenter = (imageData.getCenter?.() ?? [0, 0, 0]) as number[];
  const camRotate = vtkMouseCameraTrackballRotateManipulator.newInstance({
    button: 1,
    useFocalPointAsCenterOfRotation: true,
  });
  const actorRotate = actorRotateManipulator.newInstance({ button: 1, center: volCenter });
  let rotateMode: "camera" | "actor" = "camera";
  // 全マウスマニピュレータを張り替える（個別 remove より確実）。回転だけ mode で差し替え。
  // ── 回転中心（＝スラブ中心）の平行移動 ──
  // カメラの焦点と位置を同じベクトルだけ動かす（向き・距離・ズーム不変）。回転は焦点まわりなので回転中心も動く。
  const moveFocalTo = (target: readonly number[]) => {
    try {
      const cam: Any = renderer.getActiveCamera();
      const r = translateCameraTo(cam.getFocalPoint(), cam.getPosition(), target);
      cam.setFocalPoint(r.focal[0], r.focal[1], r.focal[2]);
      cam.setPosition(r.position[0], r.position[1], r.position[2]);
      renderer.resetCameraClippingRange();
    } catch {
      /* ignore */
    }
    render();
    notifyState();
  };
  const currentDepth = (): number => {
    const cam: Any = renderer.getActiveCamera();
    return depthAlongView(cam.getFocalPoint(), volCenter, cam.getDirectionOfProjection());
  };
  const setSlabDepthImpl = (mm: number) => {
    const cam: Any = renderer.getActiveCamera();
    moveFocalTo(targetForDepth(cam.getFocalPoint(), cam.getDirectionOfProjection(), volCenter, mm, slab.getMaxDepth()));
  };

  // Shift+ホイール = 回転中心（スラブ中心）を視線方向へ前後。修飾キー一致で判定されるため
  // 素のホイール（Zoom）とは衝突しない。SLAB 以外では何もしない。
  const depthManip = vtkMouseRangeManipulator.newInstance({ scrollEnabled: true, shift: true });
  const depthMax = slab.getMaxDepth() || 1;
  depthManip.setScrollListener(
    -depthMax,
    depthMax,
    fine,
    () => currentDepth(),
    (v: number) => {
      if (mode !== "SLAB") return;
      setSlabDepthImpl(v);
    },
  );
  installManipulators = () => {
    iStyle.removeAllMouseManipulators();
    iStyle.addMouseManipulator(rotateMode === "camera" || mode === "SLAB" ? camRotate : actorRotate);
    iStyle.addMouseManipulator(panManip);
    iStyle.addMouseManipulator(zoomManip);
    iStyle.addMouseManipulator(wlManip);
    iStyle.addMouseManipulator(depthManip);
  };
  const applyRotateMode = (m: "camera" | "actor") => {
    rotateMode = m;
    installManipulators?.();
  };
  installManipulators?.();
  // タッチ端末: ピンチ=Zoom / 2本指ドラッグ=Pan / 2本指ひねり=回転。マウスとは別系統の
  // ジェスチャマニピュレータで、installManipulators の removeAllMouseManipulators では消えない
  // ため 1 回だけ登録する（単指ドラッグは button1 に写像され回転として既に効く）。
  iStyle.addGestureManipulator(vtkGestureCameraManipulator.newInstance());
  interactor.setInteractorStyle(iStyle);

  // ── 向きギズモ（AnnotatedCube・患者 LPS ラベル）──
  // 旧 GRAPHY `AxesGizmo` を vtk.js 標準の OrientationMarkerWidget で代替（設計 §6.5）。
  // DICOM 患者 LPS: +X=Left(L) / +Y=Posterior(P) / +Z=Superior(S)。裏面は R/A/I。
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const faces = cubeFaceLabels(opts.scheme ?? "biped"); // 人は L/R/P/A/S/I（従来どおり）、四足は LE/RT/D/V/CR/CD
  const axesCube: Any = vtkAnnotatedCubeActor.newInstance();
  axesCube.setDefaultStyle({
    fontColor: "white",
    fontStyle: "bold",
    // 2 文字の面（LE/RT/CR/CD）は 1 文字より小さくして面に収める。
    fontSizeScale: (res: number) => (Object.values(faces).some((f) => f.length > 1) ? res / 3 : res / 2),
    faceColor: "#2b333b",
    edgeThickness: 0.1,
    edgeColor: "#8b97a3",
    resolution: 400,
  });
  axesCube.setXPlusFaceProperty({ text: faces.xp, faceColor: "#5b3a3a" });
  axesCube.setXMinusFaceProperty({ text: faces.xm, faceColor: "#5b3a3a" });
  axesCube.setYPlusFaceProperty({ text: faces.yp, faceColor: "#3a5b3a" });
  axesCube.setYMinusFaceProperty({ text: faces.ym, faceColor: "#3a5b3a" });
  axesCube.setZPlusFaceProperty({ text: faces.zp, faceColor: "#3a3a5b" });
  axesCube.setZMinusFaceProperty({ text: faces.zm, faceColor: "#3a3a5b" });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let axesWidget: Any = null;
  try {
    axesWidget = vtkOrientationMarkerWidget.newInstance({
      actor: axesCube,
      interactor,
      viewportCorner: OrientationCorners.BOTTOM_RIGHT,
      viewportSize: 0.15,
      minPixelSize: 80,
      maxPixelSize: 180,
    });
    axesWidget.setEnabled(true);
    axesWidget.updateMarkerOrientation?.();
  } catch {
    axesWidget = null;
  }

  // 任意クリップ面（setClipPlanes）。mapper のシェーダ面に渡した値を覚えておく（getClipPlanes・検査用）。
  let pluginClipPlanes: { origin: [number, number, number]; normal: [number, number, number] }[] = [];

  // Actor 回転モードで蓄積した各アクターの回転を初期表示（原点・無回転）に戻す（resetView・向きスナップで共用）。
  // ⚠️ rotateWXYZ は model.rotation 行列に蓄積するが model.orientation(Euler) は変えないため、
  // setOrientation(0,0,0) は「orientation 未変化＝早期 return」で rotation 行列をクリアしない。
  // 一旦別値にしてから 0 に戻すことで rotation 行列を確実に identity へリセットする。
  const resetActorRotations = () => {
    try {
      const props: Any[] = [...renderer.getActors(), ...renderer.getVolumes()];
      props.forEach((p) => {
        if (!p.setOrientation) return;
        p.setOrientation(0, 0, 0.0001);
        p.setOrientation(0, 0, 0);
        p.setOrigin?.(0, 0, 0);
      });
    } catch {
      /* ignore */
    }
  };

  // シネはマウス操作（回転・Pan）を始めたら止める（手動操作を優先）。
  const stopSpinOnUser = () => {
    if (stopSpinLoop()) notifyState();
  };
  try {
    interactor.onLeftButtonPress(stopSpinOnUser);
    interactor.onMiddleButtonPress(stopSpinOnUser);
  } catch {
    /* ignore */
  }

  // 初期カメラ（向き/位置/pan/zoom）を控える。Reset View で完全復元する
  // （vtk の resetCamera は再フィットのみで回転を戻さないため）。
  const cam0 = renderer.getActiveCamera();
  const initialCamera = {
    position: cam0.getPosition() as number[],
    focalPoint: cam0.getFocalPoint() as number[],
    viewUp: cam0.getViewUp() as number[],
    parallelScale: cam0.getParallelScale() as number,
  };

  // カメラ操作（回転/Pan/Zoom）を Info オーバーレイへ反映するため購読。
  try {
    cam0.onModified(() => notifyState());
  } catch {
    /* ignore */
  }

  /** world（LPS mm）の最近傍ボクセルの値。ボリュームの外は null。 */
  const worldSampler = (): ((w: [number, number, number]) => number | null) | null => {
    const geom = geomFromImageData(imageData);
    const data = imageData.getPointData().getScalars()?.getData() as ArrayLike<number> | undefined;
    if (!geom || !data) return null;
    const [nx, ny, nz] = geom.dims;
    return (w) => {
      const v = worldToVoxel(geom, w);
      const i = Math.round(v[0]);
      const j = Math.round(v[1]);
      const k = Math.round(v[2]);
      if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) return null;
      return data[(k * ny + j) * nx + i];
    };
  };


  // ── 平滑化（表示だけ。マッパーの入力を別の imageData に差し替える）──
  let smoothSigma = 0; // 要求している σ
  let appliedSigma = 0; // いまマッパーに入っている平滑化の σ
  let smoothedImage: Any = null;
  let smoothInputStale = false; // 切り取りなどで、入っているコピーが元と食い違っている
  let smoothGen = 0;
  let smoothComputing = false;
  let smoothProgress = 0;
  let smoothUnavailable: VtkSmoothingState["unavailable"];
  const smoothListeners = new Set<() => void>();
  const emitSmooth = () => smoothListeners.forEach((l) => l());
  const restoreOriginalInput = () => {
    cropFilter.setInputData(imageData);
    smoothedImage = null;
    appliedSigma = 0;
    smoothInputStale = false;
  };
  const startSmoothing = () => {
    const gen = ++smoothGen;
    smoothUnavailable = undefined;
    if (smoothSigma === 0) {
      restoreOriginalInput();
      smoothComputing = false;
      smoothProgress = 0;
      emitSmooth();
      render();
      return;
    }
    const src = imageData.getPointData().getScalars()?.getData() as ArrayLike<number> | undefined;
    const dims = imageData.getDimensions() as [number, number, number];
    const spacing = imageData.getSpacing() as [number, number, number];
    if (!src || !src.length) {
      smoothSigma = appliedSigma;
      smoothUnavailable = { reason: "failed" };
      emitSmooth();
      return;
    }
    const fit = smoothingFits(src.length, bytesPerVoxelOf(src), getAppliedVolumeMaxMb());
    if (!fit.fits) {
      smoothSigma = appliedSigma;
      smoothUnavailable = { reason: "memory", neededMb: fit.neededMb };
      emitSmooth();
      return;
    }
    smoothComputing = true;
    smoothProgress = 0;
    emitSmooth();
    const sigma = smoothSigma;
    void runSmoothing(src, dims, spacing, sigma, {
      isStale: () => gen !== smoothGen,
      onProgress: (p) => {
        if (gen !== smoothGen) return;
        smoothProgress = p;
        emitSmooth();
      },
    })
      .then((result) => {
        if (gen !== smoothGen || !result) return;
        // 元と同じ幾何の別 imageData。画素だけが違う（座標・向き・間隔は共通）。
        const out: Any = vtkImageData.newInstance();
        out.setDimensions(dims);
        out.setSpacing(spacing);
        out.setOrigin(imageData.getOrigin());
        out.setDirection(imageData.getDirection());
        out.getPointData().setScalars(vtkDataArray.newInstance({ numberOfComponents: 1, values: result as never }));
        cropFilter.setInputData(out);
        smoothedImage = out;
        appliedSigma = sigma;
        smoothInputStale = false;
        smoothComputing = false;
        smoothProgress = 1;
        emitSmooth();
        render();
      })
      .catch(() => {
        if (gen !== smoothGen) return;
        smoothComputing = false;
        smoothSigma = appliedSigma;
        smoothUnavailable = { reason: "failed" };
        emitSmooth();
      });
  };

  const refreshSmoothing = () => {
    if (smoothSigma === 0 && appliedSigma === 0) return;
    smoothInputStale = true;
    startSmoothing();
  };

  return {
    setBackground(rgb) {
      renderer.setBackground(rgb[0], rgb[1], rgb[2]);
      render();
    },
    setRenderQuality(q) {
      if (q === quality) return;
      quality = q;
      applyInteractionScale();
      render();
    },
    getRenderStats() {
      const node = volumeViewNode();
      if (!node || stillMs === null) return null;
      try {
        const v = node.get("_lastScale", "_useSmallViewport");
        return {
          stillMs,
          interactionScale: Number(v._lastScale),
          smallViewport: !!v._useSmallViewport,
          quality,
        };
      } catch {
        return null;
      }
    },
    setMode(next) {
      applyMode(next);
      applyCinematic(); // 陰影設定を維持
      render();
      notifyState();
    },
    setWindowLevel(c, w) {
      applyWL(c, w);
    },
    setOrthoPositions(fx, fy, fz) {
      ortho.setPositions(fx, fy, fz);
    },
    setOrthoFusion(fusion) {
      ortho.setFusion(fusion);
    },
    setSlab(p) {
      if (typeof p.thicknessMm === "number" && p.thicknessMm > 0) {
        slabParams.thicknessMm = p.thicknessMm;
        slab.setThickness(p.thicknessMm);
      }
      if (p.projection) {
        slabParams.projection = p.projection;
        slab.setProjection(p.projection);
      }
      notifyState();
    },
    getSlab() {
      const f = renderer.getActiveCamera().getFocalPoint() as number[];
      return {
        ...slabParams,
        depthMm: currentDepth(),
        maxDepthMm: slab.getMaxDepth(),
        center: [f[0], f[1], f[2]],
      };
    },
    setSlabDepth(mm) {
      setSlabDepthImpl(mm);
    },
    setRotationCenter(p) {
      moveFocalTo(p);
    },
    centerRotation() {
      moveFocalTo(volCenter);
    },
    pickMipPointAt(cssX, cssY, cssW, cssH, near) {
      try {
        const ray = makeUnprojector(renderer, cssW, cssH)?.(cssX, cssY);
        const sample = worldSampler();
        if (!ray || !sample) return null;
        const b = imageData.getBounds() as number[];
        return pickMipPoint({
          ray,
          sample,
          center: [(b[0] + b[1]) / 2, (b[2] + b[3]) / 2, (b[4] + b[5]) / 2],
          radiusMm: Math.hypot(b[1] - b[0], b[3] - b[2], b[5] - b[4]) / 2 + fine,
          stepMm: fine / 2,
          floor: center - width / 2,
          near,
        });
      } catch {
        return null;
      }
    },
    pickSlabCenterAt(cssX, cssY, cssW, cssH) {
      try {
        const unproject = makeUnprojector(renderer, cssW, cssH);
        const ray = unproject?.(cssX, cssY);
        const sample = worldSampler();
        if (!ray || !sample) return false;
        const cam: Any = renderer.getActiveCamera();
        const pt = pickSlabPoint(
          ray,
          sample,
          cam.getFocalPoint(),
          cam.getDirectionOfProjection(),
          slabParams.thicknessMm,
          slabParams.projection,
          fine / 2,
        );
        if (!pt) return false;
        moveFocalTo(pt);
        return true;
      } catch {
        return false;
      }
    },
    startSpin(opts) {
      stopSpinLoop();
      let state: SpinState = { angle: 0, dir: 1 };
      let last = performance.now();
      const loop = (now: number) => {
        const dt = Math.min(0.1, Math.max(0, (now - last) / 1000)); // タブ復帰時の大ジャンプを抑える
        last = now;
        const r = spinStep(state, dt, opts);
        state = r.next;
        try {
          const cam: Any = renderer.getActiveCamera();
          if (opts.axis === "horizontal") cam.azimuth(r.delta);
          else cam.elevation(r.delta);
          cam.orthogonalizeViewUp();
          renderer.resetCameraClippingRange();
        } catch {
          /* ignore */
        }
        render();
        spinRaf = requestAnimationFrame(loop);
      };
      spinRaf = requestAnimationFrame(loop);
      notifyState();
    },
    stopSpin() {
      if (stopSpinLoop()) notifyState();
    },
    isSpinning: () => spinRaf !== 0,
    snapOrientation(kind, flip = false) {
      resetActorRotations();
      try {
        const cam: Any = renderer.getActiveCamera();
        const f = cam.getFocalPoint() as number[];
        const dist = cam.getDistance() as number;
        const { dop, viewUp } = snapCamera(kind, flip);
        cam.setPosition(f[0] - dop[0] * dist, f[1] - dop[1] * dist, f[2] - dop[2] * dist);
        cam.setViewUp(viewUp[0], viewUp[1], viewUp[2]);
        cam.orthogonalizeViewUp();
        renderer.resetCameraClippingRange();
      } catch {
        /* ignore */
      }
      render();
      notifyState();
    },
    applyCamera(req) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const cam: Any = renderer.getActiveCamera();
      const dist = req.distanceMm ?? (cam.getDistance() as number);
      const view: ViewRequest = { direction: req.direction, up: req.up, focalPoint: req.focalPoint, distanceMm: dist };
      const r = cameraFromView(view);
      if (!r.ok) return { ok: false, reason: r.reason };
      if (req.parallelScaleMm !== undefined && !(Number.isFinite(req.parallelScaleMm) && req.parallelScaleMm > 0)) {
        return { ok: false, reason: "平行投影の縦の半分の長さは正の有限値が必要です" };
      }
      resetActorRotations();
      try {
        cam.setFocalPoint(r.focalPoint[0], r.focalPoint[1], r.focalPoint[2]);
        cam.setPosition(r.position[0], r.position[1], r.position[2]);
        cam.setViewUp(r.viewUp[0], r.viewUp[1], r.viewUp[2]);
        cam.orthogonalizeViewUp();
        if (req.projection) cam.setParallelProjection(req.projection === "parallel");
        if (req.parallelScaleMm !== undefined) cam.setParallelScale(req.parallelScaleMm);
        renderer.resetCameraClippingRange();
      } catch {
        /* ignore */
      }
      render();
      notifyState();
      return { ok: true, applied: { direction: r.direction, up: r.viewUp, right: r.right } };
    },
    setClipPlanes(planes) {
      const v = validateClipPlanes(planes);
      if (!v.ok) return { ok: false, reason: v.reason };
      try {
        mapper.removeAllClippingPlanes();
        for (const pl of v.planes) {
          const p: Any = vtkPlane.newInstance();
          p.setOrigin(pl.origin[0], pl.origin[1], pl.origin[2]);
          p.setNormal(pl.normal[0], pl.normal[1], pl.normal[2]);
          mapper.addClippingPlane(p);
        }
        pluginClipPlanes = v.planes;
      } catch (e) {
        return { ok: false, reason: `クリップ面を設定できません: ${String(e)}` };
      }
      render();
      return { ok: true };
    },
    getClipPlanes() {
      return pluginClipPlanes.map((p) => ({ origin: [...p.origin] as [number, number, number], normal: [...p.normal] as [number, number, number] }));
    },
    setUserLut(next) {
      userLut = next;
      if (next) {
        presetActive = true;
        customOpacity = null;
        lut = null;
        rebuildUser();
      } else {
        presetActive = false;
        rebuildColor();
        rebuildOpacity();
      }
      render();
    },
    setColorLut(next) {
      lut = next;
      userLut = null;
      presetActive = false; // LUT 指定は grayscale/LUT 経路（preset 解除）
      rebuildColor();
      render();
    },
    applyPreset(name, opts) {
      userLut = null;
      if (!name) {
        presetActive = false;
        rebuildColor();
        rebuildOpacity();
        render();
        return;
      }
      const p = parseViewportPreset(name);
      if (!p) return;
      // 色・不透明度は LUT と同じ経路（プリセット → LUT → 色関数・不透明度関数）で当てる。LUT 設定でそのまま編集できる。
      userLut = presetToUserLut(p.color, p.opacity, name);
      presetActive = true;
      customOpacity = null;
      lut = null;
      rebuildUser();
      // 陰影をプリセットに合わせ、Cinematic 状態も同期。opts.shading === false のときは、利用者が調整した陰影を残す（色・不透明度だけ変える）。
      if (opts?.shading === false) {
        render();
        return;
      }
      cinematic = {
        ...cinematic,
        enabled: p.shade,
        ambient: p.ambient,
        diffuse: p.diffuse,
        specular: p.specular,
        specularPower: p.specularPower,
      };
      applyCinematic();
      render();
    },
    getUserLut() {
      return userLut;
    },
    setOpacityPoints(points) {
      if (userLut) {
        userLut = null;
        presetActive = false;
        rebuildColor();
      }
      customOpacity = points;
      rebuildOpacity();
      render();
    },
    setOpacityScale(factor) {
      opacityScale = Math.max(0, Math.min(1, factor));
      rebuildOpacity();
      rebuildUser();
      render();
    },
    setClipEnabled(on) {
      if (on === clipEnabled) return;
      clipEnabled = on;
      if (on) {
        clipViewWidget = widgetManager.addWidget(cropWidget);
        widgetManager.enablePicking();
        styleClipHandles(cropWidget, clipViewWidget); // 面=黄/辺=シアン/角=青
        // ドラッグでハンドルが動く → 箱を作り直して、その範囲を crop フィルタへ渡す。
        const planeState = cropWidget.getWidgetState().getCroppingPlanes();
        const syncCropFromWidget = () => {
          const planes = planeState.getPlanes();
          if (!Array.isArray(planes) || planes.length !== 6 || String(planes) === widgetPlanes) return;
          widgetPlanes = String(planes);
          const geom = geomFromImageData(imageData);
          if (!geom) return setCropExtent(planes as number[]);
          // ウィジェットの上端の面は「ボクセル数」の位置（最後のボクセル中心の 1 つ外）にあるので、端で止める。
          // 面が反対側を越えることがあるので、軸ごとに小さい方を下端にする。
          const ordered = planes.map((v: number, i: number) => (i % 2 ? Math.max(v, planes[i - 1]) : Math.min(v, planes[i + 1])));
          const inside = insideVolume(ordered, geom.dims);
          // 視線と平行な面に沿って辺を引くと、値が大きく飛んで辺がつぶれる。その位置は採らず、直前の箱に戻す。
          if ([0, 2, 4].some((i) => inside[i + 1] - inside[i] < 1)) {
            const back = currentBox();
            const kept = back ? boxToExtent(back, geom) : null;
            if (back && kept?.ok) {
              placeHandles(back);
              setCropExtent(kept.extent);
            }
            return;
          }
          clipBox = boxFromContinuousPlanes(inside, geom, null);
          const range = boxToExtent(clipBox, geom);
          if (range.ok) setCropExtent(range.extent);
          emitBox();
        };
        clipSub = cropWidget.getWidgetState().onModified(() => {
          if (writingWidget) return;
          syncCropFromWidget();
          render();
        });
        // ウィジェットは Off 中も前のハンドル位置を持つので、有効にした直後に箱と合わせる。
        if (clipBox) placeHandles(clipBox);
        else {
          widgetPlanes = "";
          syncCropFromWidget();
        }
      } else {
        try {
          clipSub?.unsubscribe?.();
        } catch {
          /* ignore */
        }
        clipSub = null;
        try {
          widgetManager.removeWidget(cropWidget);
        } catch {
          /* ignore */
        }
        clipViewWidget = null;
        // ウィジェット（ドラッグ操作用UI）を隠すだけで、クロップ自体は維持する。
        // 全域へ戻すのは表示リセット（resetView）のタイミングのみ。
      }
      render();
    },
    resetView() {
      resetActorRotations();
      // 初期カメラを完全復元（向き＋pan＋zoom）。resetCamera だけだと回転が戻らない。
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const cam: Any = renderer.getActiveCamera();
        const p = initialCamera.position;
        const f = initialCamera.focalPoint;
        const u = initialCamera.viewUp;
        cam.setPosition(p[0], p[1], p[2]);
        cam.setFocalPoint(f[0], f[1], f[2]);
        cam.setViewUp(u[0], u[1], u[2]);
        cam.setParallelScale(initialCamera.parallelScale);
        renderer.resetCameraClippingRange();
      } catch {
        renderer.resetCamera();
      }
      // クリップ箱は Off にしても維持されるため、表示リセット時に全域へ戻す
      // （crop フィルタ本体＋ウィジェットが記憶しているハンドル位置の両方）。
      try {
        resetBox();
      } catch {
        /* ignore */
      }
      render();
      notifyState();
    },
    resize() {
      try {
        grw.resize();
      } catch {
        /* ignore */
      }
      render();
    },
    render,
    getScalarRange() {
      return range;
    },
    rescaleValues(ratio) {
      const next = rescaleValueSpaceState(
        { center, width, opacity: customOpacity, gradientOpacityMin: cinematic.gradientOpacityMin, gradientOpacityMax: cinematic.gradientOpacityMax },
        ratio,
      );
      range = scalarRangeOf(imageData);
      center = next.center;
      width = Math.max(minWindowWidth(next.center), next.width);
      customOpacity = next.opacity;
      cinematic = { ...cinematic, gradientOpacityMin: next.gradientOpacityMin, gradientOpacityMax: next.gradientOpacityMax };
      let droppedLut = false;
      if (userLut && userLut.axis.mode === "absolute") {
        userLut = null;
        presetActive = false;
        droppedLut = true;
      }
      const rspan2 = range[1] - range[0] || 1;
      wlManip.setHorizontalListener(range[0], range[1], rspan2 / 500, () => center, (v: number) => dragWL(v, width));
      wlManip.setVerticalListener(minWindowWidth(center), rspan2 * 2, rspan2 / 500, () => width, (v: number) => dragWL(center, v));
      if (userLut) rebuildUser();
      else {
        rebuildColor();
        rebuildOpacity();
      }
      applyCinematic();
      ortho.setWindowLevel(center, width);
      refreshSmoothing();
      render();
      notifyState();
      return { droppedLut };
    },
    async captureFrame(opts) {
      try {
        const size: number[] | undefined = openGLRw()?.getSize?.();
        const long = size ? Math.max(size[0], size[1]) : 0;
        const scale = opts?.maxLongSide && long > opts.maxLongSide ? opts.maxLongSide / long : 1;
        const pending = (renderWindow as Any).captureImages("image/png", scale !== 1 ? { scale } : {}) as Promise<string>[];
        renderWindow.render();
        const url = await pending[0];
        const m = /^data:image\/png;base64,(.+)$/.exec(url ?? "");
        if (!m) return null;
        const bin = atob(m[1]);
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return out;
      } catch {
        return null;
      }
    },
    replaceScalars(values) {
      const sc = imageData.getPointData().getScalars();
      sc.setData(values as Float32Array);
      sc.modified();
      imageData.modified();
      range = scalarRangeOf(imageData);
      const rspan2 = range[1] - range[0] || 1;
      wlManip.setHorizontalListener(range[0], range[1], rspan2 / 500, () => center, (v: number) => dragWL(v, width));
      wlManip.setVerticalListener(minWindowWidth(center), rspan2 * 2, rspan2 / 500, () => width, (v: number) => dragWL(center, v));
      if (userLut) rebuildUser();
      else {
        rebuildColor();
        rebuildOpacity();
      }
      applyCinematic();
      ortho.setWindowLevel(center, width);
      refreshSmoothing();
      render();
      notifyState();
    },
    setSmoothing(sigmaMm) {
      if (!isValidSigmaMm(sigmaMm)) return false;
      smoothSigma = sigmaMm;
      startSmoothing();
      return true;
    },
    cancelSmoothing() {
      if (!smoothComputing) return;
      smoothGen++;
      smoothComputing = false;
      if (smoothInputStale) {
        smoothSigma = 0;
        restoreOriginalInput();
      } else {
        smoothSigma = appliedSigma;
      }
      emitSmooth();
      render();
    },
    refreshSmoothing,
    getSmoothing() {
      return { sigmaMm: smoothSigma, computing: smoothComputing, progress: smoothProgress, unavailable: smoothUnavailable };
    },
    onSmoothingChanged(cb) {
      smoothListeners.add(cb);
      return () => {
        smoothListeners.delete(cb);
      };
    },
    getMapperInputStats(extent) {
      const img: Any = smoothedImage ?? imageData;
      const data = img.getPointData().getScalars()?.getData() as ArrayLike<number> | undefined;
      const d = img.getDimensions() as number[];
      if (!data) return null;
      const [i0, i1, j0, j1, k0, k1] = extent;
      let n = 0;
      let sum = 0;
      let sum2 = 0;
      for (let k = Math.max(0, k0); k <= Math.min(d[2] - 1, k1); k++) {
        for (let j = Math.max(0, j0); j <= Math.min(d[1] - 1, j1); j++) {
          for (let i = Math.max(0, i0); i <= Math.min(d[0] - 1, i1); i++) {
            const v = data[(k * d[1] + j) * d[0] + i];
            n++;
            sum += v;
            sum2 += v * v;
          }
        }
      }
      if (n === 0) return null;
      const mean = sum / n;
      return { mean, std: Math.sqrt(Math.max(0, sum2 / n - mean * mean)), smoothed: smoothedImage !== null };
    },
    getSceneParts() {
      return { renderer, render, imageData, volumeActor: actor };
    },
    subscribeClip(cb) {
      clipListeners.add(cb);
      try {
        cb(currentClipExtent);
      } catch {
        /* ignore */
      }
      return () => {
        clipListeners.delete(cb);
      };
    },
    getClipBox: currentBox,
    autoCropBox() {
      const geom = geomFromImageData(imageData);
      const data = imageData.getPointData().getScalars()?.getData() as ArrayLike<number> | undefined;
      if (!geom || !data) return null;
      const extent = extentWithoutBorder(data, geom.dims);
      const trimmed = extent.some((v, i) => v !== (i % 2 ? geom.dims[i >> 1] - 1 : 0));
      return { box: boxFromContinuousPlanes(extent, geom, null), trimmed };
    },
    getVoxelSpacing() {
      const geom = geomFromImageData(imageData);
      return geom ? [...geom.spacing] : null;
    },
    setClipBox(box) {
      const geom = geomFromImageData(imageData);
      const range: BoxExtent = geom ? boxToExtent(box, geom) : { ok: false, reason: "invalid" };
      if (!range.ok) return range;
      clipBox = box;
      setCropExtent(range.extent);
      placeHandles(box);
      emitBox();
      render();
      return range;
    },
    resetClipBox() {
      resetBox();
      render();
    },
    subscribeClipBox(cb) {
      boxListeners.add(cb);
      const box = currentBox();
      if (box) cb(box);
      return () => void boxListeners.delete(cb);
    },
    getState() {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const cam: Any = renderer.getActiveCamera();
      const position = cam.getPosition() as number[];
      const focalPoint = cam.getFocalPoint() as number[];
      const viewUp = cam.getViewUp() as number[];
      const parallelScale = cam.getParallelScale() as number;
      const dx = position[0] - focalPoint[0];
      const dy = position[1] - focalPoint[1];
      const dz = position[2] - focalPoint[2];
      const rlen = Math.hypot(dx, dy, dz) || 1;
      const azimuth = (Math.atan2(dx, dz) * 180) / Math.PI;
      const elevation = (Math.asin(Math.max(-1, Math.min(1, dy / rlen))) * 180) / Math.PI;
      return {
        position: [position[0], position[1], position[2]],
        focalPoint: [focalPoint[0], focalPoint[1], focalPoint[2]],
        viewUp: [viewUp[0], viewUp[1], viewUp[2]],
        parallelScale,
        azimuth,
        elevation,
        center,
        width,
        mode,
      };
    },
    applyState(s) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const cam: Any = renderer.getActiveCamera();
      if (s.mode && s.mode !== mode) applyMode(s.mode);
      if (s.position) cam.setPosition(s.position[0], s.position[1], s.position[2]);
      if (s.focalPoint) cam.setFocalPoint(s.focalPoint[0], s.focalPoint[1], s.focalPoint[2]);
      if (s.viewUp) cam.setViewUp(s.viewUp[0], s.viewUp[1], s.viewUp[2]);
      if (typeof s.parallelScale === "number" && s.parallelScale > 0) cam.setParallelScale(s.parallelScale);
      if (typeof s.center === "number" || typeof s.width === "number") {
        applyWL(s.center ?? center, s.width ?? width);
      }
      try {
        renderer.resetCameraClippingRange();
      } catch {
        /* ignore */
      }
      applyCinematic();
      render();
      notifyState();
    },
    applyOrientation(azimuth, elevation, roll) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const cam: Any = renderer.getActiveCamera();
      const p = initialCamera.position;
      const f = initialCamera.focalPoint;
      const u = initialCamera.viewUp;
      cam.setPosition(p[0], p[1], p[2]);
      cam.setFocalPoint(f[0], f[1], f[2]);
      cam.setViewUp(u[0], u[1], u[2]);
      if (azimuth) cam.azimuth(azimuth);
      if (elevation) cam.elevation(elevation);
      if (roll) cam.roll(roll);
      try {
        cam.orthogonalizeViewUp();
        renderer.resetCameraClippingRange();
      } catch {
        /* ignore */
      }
      render();
      notifyState();
    },
    onStateChanged(cb) {
      stateListeners.add(cb);
      return () => {
        stateListeners.delete(cb);
      };
    },
    setCinematic(params) {
      cinematic = { ...cinematic, ...params };
      applyCinematic();
      render();
    },
    getCinematic() {
      return { ...cinematic };
    },
    setRotateMode(m) {
      applyRotateMode(m);
    },
    getRotateMode() {
      return rotateMode;
    },
    setParallelProjection(on) {
      try {
        const cam: Any = renderer.getActiveCamera();
        cam.setParallelProjection(on);
        renderer.resetCamera();
        renderer.resetCameraClippingRange();
        render();
      } catch {
        /* ignore */
      }
    },
    setAxesEnabled(on) {
      try {
        axesWidget?.setEnabled(on);
        if (on) axesWidget?.updateMarkerOrientation?.();
        render();
      } catch {
        /* ignore */
      }
    },
    getOpacityUnitDistance() {
      try {
        const d = Number(prop.getScalarOpacityUnitDistance(0));
        return Number.isFinite(d) && d > 0 ? d : 1.0;
      } catch {
        return 1.0;
      }
    },
    setHandlePlanesForTest(planes) {
      cropWidget.getWidgetState().getCroppingPlanes().setPlanes(planes);
      render();
    },
    setCropExtentForTest(extent) {
      setCropExtent(extent);
      render();
    },
    getPickState() {
      let unitDistance = 1;
      try {
        const u = Number(prop.getScalarOpacityUnitDistance(0));
        if (Number.isFinite(u) && u > 0) unitDistance = u;
      } catch {
        /* vtk の既定 */
      }
      return {
        model: {
          opacity: (v: number) => Number((otf as Any).getValue(v)) || 0,
          sampleDistance: mapper.getSampleDistance(),
          unitDistance,
          gradient: cinematic.enabled && cinematic.gradientOpacity ? { min: cinematic.gradientOpacityMin, max: cinematic.gradientOpacityMax } : null,
        },
        clipExtent: currentClipExtent.slice(),
      };
    },
    getLut256() {
      const out = new Uint8Array(256 * 4);
      const [lo, hi] = range;
      const rgb: number[] = [0, 0, 0];
      for (let i = 0; i < 256; i++) {
        const v = lo + ((hi - lo) * i) / 255;
        try {
          ctf.getColor(v, rgb);
        } catch {
          rgb[0] = rgb[1] = rgb[2] = i / 255;
        }
        let a = 0;
        try {
          a = (otf as Any).getValue(v);
        } catch {
          a = i / 255;
        }
        out[i * 4] = Math.max(0, Math.min(255, Math.round(rgb[0] * 255)));
        out[i * 4 + 1] = Math.max(0, Math.min(255, Math.round(rgb[1] * 255)));
        out[i * 4 + 2] = Math.max(0, Math.min(255, Math.round(rgb[2] * 255)));
        out[i * 4 + 3] = Math.max(0, Math.min(255, Math.round((Number.isFinite(a) ? a : 0) * 255)));
      }
      return out;
    },
    destroy() {
      smoothGen++;
      smoothListeners.clear();
      try {
        axesWidget?.setEnabled(false);
        axesWidget?.delete?.();
      } catch {
        /* ignore */
      }
      try {
        ortho.destroy();
      } catch {
        /* ignore */
      }
      stopSpinLoop();
      try {
        slab.destroy();
      } catch {
        /* ignore */
      }
      try {
        clipSub?.unsubscribe?.();
      } catch {
        /* ignore */
      }
      try {
        widgetManager.delete?.();
      } catch {
        /* ignore */
      }
      // ⚠️ 破棄順序が重要:
      //   1) interactor のイベント解除（DOM 参照を切る）
      //   2) WebGL コンテキストを明示ロスト（vtk.js は解放しない。上の forceLoseContext 参照）
      //   3) grw.delete()（canvas を DOM から外す）
      // 2 を省くと開閉のたびにコンテキストが積み上がり、上限超過で白画面→再オープン不能になる。
      try {
        interactor.unbindEvents?.();
      } catch {
        /* ignore */
      }
      try {
        // macro.moveToProtected 済みのため accessor 名は getApiSpecificRenderWindow。
        const openGLRw: Any = (grw as Any).getApiSpecificRenderWindow?.();
        forceLoseContext(openGLRw?.getContext?.());
      } catch {
        /* ignore */
      }
      try {
        grw.delete();
      } catch {
        /* ignore */
      }
      void clipViewWidget;
    },
  };
}
