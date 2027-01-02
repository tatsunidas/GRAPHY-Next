/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { canWithdraw, MAX_PROPOSALS, planProposal, proposalMeta, provenanceOf, reviewOf, type ProposalSlicePlane } from "./roiProposal";
import { proposalShapeOf } from "./roiProposalWatch";
import type { LpsPoint } from "./patientGeometry";
import { brushBounds, getBrushDiameter, type BrushBounds } from "./brushSize";
import { brushStrategies, scissorStrategies } from "./ruleStrategies";
import { withAlgorithm } from "../plugins/pluginProvenance";
import { importLabelVolume } from "./maskFrames";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { prepareScalarsForRender, scalarsOf } from "./scalarRange";
import { RenderingEngine, Enums, EVENTS, cache, eventTarget, metaData, utilities, getEnabledElement, type Types } from "@cornerstonejs/core";
import { sliceIppOf } from "./sliceIpp";
import {
  ToolGroupManager,
  PanTool,
  ZoomTool,
  WindowLevelTool,
  LengthTool,
  BidirectionalTool,
  AngleTool,
  CobbAngleTool,
  MagnifyTool,
  EllipticalROITool,
  CircleROITool,
  RectangleROITool,
  ProbeTool,
  LabelTool,
  ArrowAnnotateTool,
  PlanarFreehandROITool,
  SculptorTool,
  BrushTool,
  annotation as csAnnotation,
  segmentation as csSeg,
  utilities as csToolsUtilities,
  Enums as csToolsEnums,
} from "@cornerstonejs/tools";
import { prepareStackSegmentation, activatePaintTarget, ensurePaintTarget, reattachStackSegmentations, disposeViewportSegmentation, noteSegViewport, isEditTargetOnViewport, getSegmentVisible } from "./segmentation";
import { paintedRowName } from "./roiRows";
import { paintStartOf } from "./editTargetGate";
import { installRoiDeleteKey, removeRois } from "./roiDelete";
import { installEditUndoKeys } from "./editUndoKeys";
import { WandTool, commitWand } from "./wandTool";
import { CrossPointTool, CROSS_POINT_TOOL_NAME } from "./crossPointTool";
import { crossPointForTile, bindCrossPointViewport, getCrossPoint, subscribeCrossPoint, tileStatusFor, type TileStatus } from "./crossPoint";
import { CrossPointMarker } from "./CrossPointMarker";
import { LevelSetTool, commitLevelSet } from "./levelSetsTool";
import { TOOL_IDS } from "./toolIds";
import { OverflowRow } from "./OverflowRow";
import { ToolIcon } from "../icons/ToolIcon";
import { UI_ICON_FILES, ACTIVE_ICON_STYLE } from "../icons/toolIcons";
import { emitToast } from "./toast";
import { isRoiLocked, partitionByLock } from "./roiLock";
import { forgetLabelVolume, isLabelVolumeOf } from "./labelVolumeOrigin";
import type { SavedRoi } from "./roiPersistence";
import { buildBidirectionalHandles, buildContourVertices, buildRoiHandles, isBidirectionalCreateTool, isContourCreateTool, isValidShowStats, maxExtentFromImage, sliceToleranceFromStack, type RoiCreateGeometry } from "./roiCreate";
import { installTrueMagnification } from "./magnifier";
import { ERASER_TOOL_ID, WAND2D_TOOL_ID, WAND3D_TOOL_ID, LEVELSET2D_TOOL_ID, SCISSORS_TOOL_ID } from "./toolIds";
import { commitThreshold } from "./thresholdTool";
import { getScissors, setScissorsActive, subscribeScissors, scissorsToolName, scissorsStrategy, SCISSORS_TOOL_NAMES } from "./scissorsStore";
import { setViewerContext, clearViewerContext, getViewerContext, type ViewerContext } from "./viewerContext";
import { deleteRoiMaskMeta, getRoiMaskMeta, setRoiMaskMeta, subscribeRoiMaskStore } from "./roiMaskStore";
import { noteFocusedTile } from "./focusedTile";
import { type PasteContext, type RoiClipboardEntry, copyRoisToClipboard, readRoiWorldEntry, duplicateRoi as duplicateRoiEntry, hasClipboardRoi, imageGridOf, makePixelToWorld, ownsImage, pasteRoisInto, placeMoved } from "./roiClipboard";
import { interpolateShape, planInterpolation, type InterpKey } from "./roiInterpolate";
import { emitRoiReveal } from "./roiReveal";
import { reconcileGlobalAnnotations } from "./globalRoiSync";
import { loadRoisCached, scheduleRoiSave } from "./roiSaveStore";
import { addSavedRoiToViewport, cancelDeferredRestore, holdOpenSops, restoreRoisIntoStack } from "./roiRestore";
import { matchScope, scopeBaseOf } from "./phaseRoi";
import { restoreMasks } from "./maskSaveStore";
import { phaseTimeOf, preparePhaseMasks } from "./maskPhases";
import { listRoi3d, subscribeRoi3d } from "./roiLedger";
import { hydrateSolidsForSeries, seriesToHydrate } from "./roiSolidSync";
import { hydrateMeasuresForSeries } from "./roiMeasureSync";
import { solidCanvasOutline, type SolidCanvasOutline } from "./solidPreview";
import { ensureCornerstoneInitialized } from "./cornerstoneSetup";
import { applyTransform, hasDrawableSize, hasFiniteScale, isFinitePresentation, isPanned, readTransform, refitWithPresentation, type ViewTransform, FIT_TRANSFORM } from "./transform";
import { fmtValue, scaleBarColors, scaleBarLabels, SCALE_BAR_WIDTH } from "./valueScaleBar";
import { readImageInfo, sampleAtCanvas, computeSliceSpacing, calibratedUnit, type ImageInfo, type PixelSample } from "./imageInfo";
import { dicomDateToIso, readColormapName, readInvert, resolveSliceIndex } from "./viewportRead";
import { paddingRangeOf, readModalitySlice, readModalitySliceSync } from "./pixelCalibration";
import { dicomWindowsOf, publishTileWindows } from "./dicomWindows";
import { pixelsInBox, regionWindow, type CanvasBox } from "./rangeWindow";
import { presetWindow } from "../viewer2d/wlPresets";
import { fetchSettings } from "../settings/settingsApi";
import { repairColorFunction, type RepairableViewport } from "./colorFunctionRepair";
import { followedWindowOf, followFrameWindow } from "./frameWindowFollow";
import { rangeFromWindow, voiFunctionOfViewport, windowFromRange, type VoiRange as WindowRange } from "./voiFunction";
import { convertRange, type Tone, type ToneChoice } from "./toneCurve";
import { viewportRotation, type PresentationDisplay } from "./xaPresentationApply";
import { notifyTone, TileTone, type ToneSnapshot, type ToneState, type ToneViewport } from "./tileTone";
import { headerVoiFunction, voiLutOf } from "./voiLut";
import { thickSlabSourceImageId } from "./thickSlab";
import { flatSliceGuardRange, refineFlatSliceWindow, type VoiRange } from "./flatSliceWindow";
import { headerWindowUsable, rescaleCollapses, resolveHeaderFallback, seriesSpreadRange } from "./initialWindow";
import { readModalityValues, readModalityValuesCalibrated } from "./seriesValues";
import { autoWindowFromScalars } from "./autoWindow";
import { dataRangeWithoutPadding } from "./pixelPadding";
import {
  getWindowSource,
  isAutomaticOrigin,
  setWindowSource,
  WINDOW_SOURCE_EVENT,
  windowSourceLabelKey,
  type WindowOrigin,
  type WindowSourceState,
} from "./windowSource";
import { defaultCalibratedWindow } from "./calibratedWindow";
import type { SuvType } from "./suv";
import { autoWindow, rasterizeOverlay, type OverlayWindow } from "./overlayRaster";
import { framePixelsBase64, hasNonFinite, storedUnitOf } from "./derivedSeriesEncode";
import { encodeForSave } from "./pixelQuantity";
import { httpSend } from "../http";
import { emitDbChanged } from "../dbEvents";
import { overlayPlacement, type ImageRect } from "./overlayPlacement";
import { visibleImageRegion, type VisibleRegion } from "./visibleRegion";
// 配置の純関数は overlayPlacement.ts が正。ここは既存の import 元との互換のため再輸出する。
export { overlayPlacement, type ImageRect } from "./overlayPlacement";
import { computeOrientationMarkers, type OrientationMarkers } from "./orientation";
import { relabel, type OrientationScheme } from "./orientationScheme";
import { computeScaleBar, type ScaleBar } from "./scaleBar";
import { getOrCreateCameraSync, getOrCreateVoiOriginSync, getOrCreateVoiSync, getOrCreatePresentationSync, getOrCreateSeriesVoiSync, broadcastSeriesProperties, captureVoiBaseline, clearVoiBaseline } from "./sync";
import { registerReferenceSource, bumpReference, subscribeReference, computeReferenceSegments, type RefSegment } from "./referenceLines";
import { srGroupPayload } from "./srPayload";
import { registerPresentationTarget, registerViewerCommands, requestTool, type ViewerCommands, type ViewerDerivedSeriesRequest, type ViewerDerivedSeriesResult, type ViewerOverlay, type ViewerPixelData, type ViewerPdfDocumentRequest, type ViewerSrRequest, type ViewerSrResult, type ViewerPixelDataOptions, type ViewerAngioReportRequest, type ViewerPresentationStateRequest, type ViewerRoi, type ViewerSpatialCalibration, type ViewerTargetInfo, type ViewerViewState, type ViewerXaState, type ViewerXaCine, ViewerLabelVolume, ViewerLabelVolumeResult , type RangePickResult } from "./viewerCommands";
import { bytesToBase64, studyMismatch } from "./pdfDocument";
import { buildCreatedRoiMeta, buildPluginMeta, computeCalipers, hasShapeCalipers, pickPluginMeta, planeHasGeometry, readRoiStats, roiPointsPx, roiVerticesLps } from "./roiRead";
import { caliperPointsPx } from "./roiStats";
import { CONTOUR_TOOL_NAMES, SPLINE_TYPE_LINEAR, cancelContourDrawing, guardSculptor, sculptorToolConfig } from "./roiContourTools";
import { POINT_ROI_TOOL_NAME } from "./pointRoiTool";
import { parsePluginVolumeImageId } from "../plugins/pluginVolumeScheme";
import { annotationRoiKind, nextPointName } from "./roiKind";
import { getRoiDefaultName } from "./roiDefaultName";
import { convertMeasureToRoi } from "./measureToRoi";
import { installInteriorGrab, installSelectionGestures } from "./roiInteriorGrab";
import { installRangeSelect, RoiRangeTool, ROI_RANGE_TOOL_NAME } from "./roiRangeSelect";
import { installArrowName, installArrowOnly, installLabelEdit, textAnnotationConfig } from "./textAnnotationTools";
import { measureToolConfig } from "./roiStatsTextBox";
import { useRoiStatsDisplay } from "./roiStatsDisplay";
import { ensureMouseBindingsLoaded, getMouseBindings, subscribeMouseBindings } from "./mouseBindings";
import { applyMouseBindings } from "./mouseBindingsApply";
import { computeRoiStatsNow, getRoiStats, subscribeRoiStats } from "./roiStatsStore";
import { buildRoiStatsCornerRows, sameCornerRows, type RoiStatsCornerRow } from "./roiStatsCorner";
import { subscribeSuvStore, suvForImageId, seriesUidOf } from "./suvStore";
import {
  getFusionProbeData,
  getLayerProbes,
  subscribeFusionProbeData,
  hasFusionProbe,
  sampleFusionValue,
  subscribeFusionProbe,
  type FusionProbeSample,
} from "./fusionProbe";
import { resolveOverlay } from "./overlayText";
import { overlayFontSizeOf, useOverlayConfigSet } from "./overlayConfig";
import { ImageInfoPanel } from "./ImageInfoPanel";
import { useColorProblem } from "./colorPixelGate";
import { ColorProblemOverlay, colorProblemNote } from "./ColorProblemOverlay";
import { matchesCombo } from "../shortcuts/registry";
import { useI18n } from "../i18n/i18n";
import { LutDialog } from "./LutDialog";
import { loadLutContext } from "./lutContext";
import { createLutRoiSource2d, emitLutRoiSliceChange, type LutRoi2dContext } from "./lutRoiHistogram";
import { reverseRgbPoints, rgbPoints2D, toLutData, type UserLut } from "./lutProfile";
import {
  apiBase,
  createPluginAngioSr,
  createPluginXaPresentationState,
  fetchInstances,
  fetchLutData,
  fetchSeries,
  type AngioPluginSrRequest,
  type LutData,
} from "../api";
import { firstSopOutsideStudy } from "../plugins/pluginSopScope";
import { frameOfImageId, sopFromImageId, sopUidFromImageId } from "./imageId";
import { buildPluginAnalysisRecord, type PluginAnalysisInput } from "../report/analysisResults";
import { publishAnalysisResult } from "../report/analysisResultStore";
import { LoadingSpinner } from "./LoadingSpinner";
// H35 / H36: 校正の出自と XA の表示状態。**どちらも既存の単一入口へ委譲するだけ**
// （ここで PixelSpacing やタグを直に読むと、本体の表示とプラグインの数値がずれる）。
import { calibrationForImageId, rtImageInfoFor } from "./xaCalibrationProvider";
import { toViewerSpatialCalibration } from "./xaCalibration";
import { dsaNativeImageId, dsaStateForImageId, readXaDsaTags } from "./dsaLoader";
import { readXaViewGeometry } from "./xaViewGeometryProvider";
import type { InterpolateRoisResult, MaskToContoursResult, PaintedRoiInfo, ViewerXaGeometry } from "./viewerCommands";
import { isAreaRoi, rasterizeRoi, readMask, type RoiOperand } from "./roiBooleanOps";
import type { MaskReplaceContextResult } from "./viewerCommands";
import { dataSetOf } from "./overlayText";
import { readDicomString } from "./dicomText";
import { contoursOfMask } from "./maskToContour";
import { isSegmentForeground } from "./maskStatsCore";
// H40: シネの時間軸。**決定そのものは既存の単一入口に委譲する**（規則を 2 か所に持たない）。
import { readXaCineSource } from "./xaCine";
import { frameStartTimesMs, isUniformFrameTime, resolveXaFps } from "./xaCineTiming";
import { worldSpacingOf, worldToImageCoords } from "./imageCoords";
import { transferEntryToStack, type RoiWorldEntry } from "./roiTransfer";
import type { PlaceRoiByWorldResult } from "./viewerCommands";
import { useDateFormat } from "../i18n/dateFormat";
import { listSegmentsForStack, readSegmentMask, type PluginSegment, type PluginSegmentMask } from "./segmentMask";
import { cornerstoneSegmentAccess } from "./segmentAccess";

type ViewSnapshot = { transform: ViewTransform; voi: { lower: number; upper: number } | null; source: WindowSourceState | null; tone?: ToneSnapshot };

/** カラー（RGB/YBR/PALETTE）画像か。MONOCHROME 以外を色付きとみなす。LUT/Invert の可否判定に使う。 */
function isColorImage(inf: ImageInfo | null): boolean {
  const p = inf?.photometricInterpretation;
  return !!p && !/MONOCHROME/i.test(p);
}

// LUT 解除（グレースケール復帰）用の線形グレースケール colormap 名。
// Cornerstone は colormap の明示「解除」手段を公開しないため、これを適用して戻す。
const GRAY_COLORMAP = "graphy-gray";
/** MONOCHROME1（低い値が白）の画像用。colormap は DICOM の反転表示を引き継がないので、色の並びを反転して登録する。 */
const MONO1_TAG = "~m1";
const GRAY_COLORMAP_M1 = `${GRAY_COLORMAP}${MONO1_TAG}`;
/** MONOCHROME1 か（LUT を当てるときに色の並びを反転するかの判定）。 */
const isMono1 = (inf: ImageInfo | null): boolean => /MONOCHROME1/i.test(inf?.photometricInterpretation ?? "");
/** LUT を Cornerstone の colormap として登録するときの名前の接頭辞（`graphy-lut-<LUT 名>`）。 */
const LUT_COLORMAP_PREFIX = "graphy-lut-";
/** 自作 LUT の colormap 名 = prefix + LUT 名 + この印 + 版.連番。同名の古い登録を掴まないよう、適用のたびに変える。 */
const USER_LUT_TAG = "~u";

// 計測（ROI）ツール名。setActiveTool で左ドラッグに割り当てる。
const MEASURE_TOOLS = [
  LengthTool.toolName,
  BidirectionalTool.toolName,
  AngleTool.toolName,
  CobbAngleTool.toolName,
  EllipticalROITool.toolName,
  CircleROITool.toolName,
  RectangleROITool.toolName,
  ProbeTool.toolName,
  // 輪郭系（ポリゴン/フリーハンド × 閉じる/閉じない）。viewer/roiContourTools.ts
  CONTOUR_TOOL_NAMES.polygon,
  CONTOUR_TOOL_NAMES.polyline,
  CONTOUR_TOOL_NAMES.freehand,
  CONTOUR_TOOL_NAMES.freeLine,
  // 点 ROI（Probe と同じ操作。計測ではなく ROI として扱う）。viewer/pointRoiTool.ts
  POINT_ROI_TOOL_NAME,
];
// テキスト注釈（文字だけ／矢印付き）。計測ではない（統計の差し替え・閉じた ROI の内側ドラッグ移動は受けない）。
const TEXT_TOOLS = [LabelTool.toolName, ArrowAnnotateTool.toolName];
// 左ドラッグに割り当て可能なツール一覧（操作＋計測＋ブラシ＋3D Wand＋Level Sets）。
const PRIMARY_TOOLS = [WindowLevelTool.toolName, PanTool.toolName, ZoomTool.toolName, MagnifyTool.toolName, ...MEASURE_TOOLS, ...TEXT_TOOLS, SculptorTool.toolName, BrushTool.toolName, WandTool.toolName, LevelSetTool.toolName, CrossPointTool.toolName, RoiRangeTool.toolName, ...SCISSORS_TOOL_NAMES];
/** 論理ツール ID（Eraser・Wand 2D/3D・Level Sets・Scissors を含む）→ 左ドラッグに付ける Cornerstone のツール名。 */
function physicalPrimaryTool(toolName: string): string {
  if (toolName === ERASER_TOOL_ID) return BrushTool.toolName;
  if (toolName === WAND2D_TOOL_ID || toolName === WAND3D_TOOL_ID) return WandTool.toolName;
  if (toolName === LEVELSET2D_TOOL_ID) return LevelSetTool.toolName;
  if (toolName === SCISSORS_TOOL_ID) return scissorsToolName(getScissors().shape);
  return toolName;
}
// 描画/計測/セグメンテーション系ツール（左ドラッグ占有）。これらが有効な間は per-tile の Pan↔W/L 切替を抑止し、
// 先にツールバーで解除するよう促す（グローバルツールが優先＝ナビ切替が黙って効かないのを避ける）。
/** 塗り先（編集対象の○）を使うツール。○が別のタイルにあるタイルでは使わせない（viewer/editTargetGate.ts）。 */
const SEG_EDIT_TOOLS = new Set<string>([BrushTool.toolName, ERASER_TOOL_ID, WAND2D_TOOL_ID, WAND3D_TOOL_ID, LEVELSET2D_TOOL_ID, SCISSORS_TOOL_ID]);
let lastEditGateToastAt = 0;
const BLOCKING_TOOLS = new Set<string>([...MEASURE_TOOLS, ...TEXT_TOOLS, SculptorTool.toolName, BrushTool.toolName, ERASER_TOOL_ID, WAND2D_TOOL_ID, WAND3D_TOOL_ID, LEVELSET2D_TOOL_ID, SCISSORS_TOOL_ID, CROSS_POINT_TOOL_NAME, ROI_RANGE_TOOL_NAME]);

// 単一の RenderingEngine を全ビューポートで共有する（WebGL コンテキストを 1 つに保つ＝省メモリ）。
export const ENGINE_ID = "graphy-engine";
let sharedEngine: RenderingEngine | null = null;
function getEngine(): RenderingEngine {
  if (!sharedEngine) {
    sharedEngine = new RenderingEngine(ENGINE_ID);
  }
  return sharedEngine;
}

/**
 * エンジン単位でまとめて 1 回だけリサイズする（タイルレイアウト変更時の zoom ずれ対策）。
 *
 * <p>問題: `engine.resize()` は共有エンジン上の<b>全</b>ビューポートに対して
 * `resetCameraForResize()` を呼び、各ビューポートの `initialCamera`（＝Fit 基準＝zoom 100% の
 * 基準スケール）を<b>新しいサイズの Fit 値へ差し替える</b>（`keepCamera` で戻るのは
 * parallelScale だけ）。タイルごとの ResizeObserver がそれぞれ `engine.resize()` を呼ぶと、
 * 最初に走ったタイル以外は「すでに新 Fit で再基準化された」相対 zoom を読んでしまい、
 * それを再適用するので絶対スケールが据え置かれ、レイアウト変更のたびに表示倍率が
 * newFit/oldFit 倍ずれる（タイルのアスペクト比が変わると Fit 値が変わるため顕在化する）。
 *
 * <p>対策: リサイズ要求を rAF で 1 回に束ね、<b>engine.resize の前に全ビューポートの
 * ViewPresentation を退避</b>してから、リサイズ後に各ビューポートで再 Fit＋再適用する。
 * これで「どのタイルの ResizeObserver が先に走ったか」に結果が依存しなくなる。
 */
let engineResizeScheduled = false;
export function scheduleEngineResize(engine: RenderingEngine): void {
  if (engineResizeScheduled) return;
  engineResizeScheduled = true;
  requestAnimationFrame(() => {
    engineResizeScheduled = false;
    try {
      // ★ engine.resize より前に退避する（この時点の zoom は旧 Fit 基準＝正しい相対値）。
      const snaps: { vp: Types.IStackViewport; pres: ReturnType<Types.IStackViewport["getViewPresentation"]> }[] = [];
      for (const vp of engine.getViewports() as Types.IStackViewport[]) {
        try { snaps.push({ vp, pres: vp.getViewPresentation() }); } catch { /* 未初期化はスキップ */ }
      }
      engine.resize(true, true); // canvas のみ新サイズへ（カメラ維持＝自動再フィットしない）
      for (const { vp, pres } of snaps) {
        try {
          // 各 viewport を現在の要素サイズへ再フィットし、有限な退避だけ再適用する（NaN は再適用しない）。
          // 暴走（50倍/1/50 超・NaN）はクリーンなフィットへ戻す。寸法 0 では何もしない。
          refitWithPresentation(vp, pres);
          vp.render();
        } catch { /* 破棄済み viewport は無視 */ }
      }
    } catch { /* エンジン破棄済み等は無視 */ }
  });
}

let viewportSeq = 0;

/** メイン effect 1 回分の後始末。C/T 切替時に次の effect が viewport ごと引き取れるよう遅延させる。 */
type LiveSetup = { teardown: () => void; ready: boolean; pending: boolean };

/**
 * 後始末を 1 マイクロタスク遅らせる。React は前回 effect の cleanup と次の effect を同じ同期処理で
 * 続けて呼ぶので、次の effect が `pending` を下ろせば取り消せる（アンマウント時は誰も下ろさない）。
 */
function deferTeardown(live: LiveSetup, ref: { current: LiveSetup | null }): void {
  live.pending = true;
  queueMicrotask(() => {
    if (!live.pending) return;
    live.pending = false;
    if (ref.current === live) ref.current = null;
    live.teardown();
  });
}

/**
 * 2D 画像ビューア（単一スライス＋表示変換）。
 *
 * <p>表示の約束:
 * <ul>
 *   <li>表示倍率はコンポーネントサイズに Fit した状態を <b>1.0（100%）</b>とする。</li>
 *   <li>既定原点はコンポーネント中央（画像が中央）。</li>
 *   <li>zoom / pan / 上下左右 flip / rotation は <b>すべて affine（ViewPresentation）で管理</b>。</li>
 *   <li>コンポーネントの拡縮に追従して画像サイズを再 Fit（相対 zoom は維持）。</li>
 *   <li>zoom が 1.0 以外、または pan オフセットがあると Pan 状態 = true。</li>
 * </ul>
 *
 * <p>レイヤ: 深層に Cornerstone3D の StackViewport（canvas／WebGL）。上に DOM オーバーレイを
 * `pointer-events:none` で重ねる。入力はビューポート要素が処理（最前面の不透明イベント層は置かない）。
 */
/** 画像上オーバーレイの表示可否。SeriesViewer から制御。 */
export interface ViewerOverlays {
  text?: boolean;
  caliper?: boolean;
  orientation?: boolean;
}

/** 現在スライスの画像が画面上に描画されている矩形（wrap 内の CSS px）。 */
/** プラグインの値マップの保持形（`ViewerOverlay` ＋ 対象スライスの imageId ＋ 解決済み既定値）。 */
interface PluginOverlayState {
  imageId: string;
  data: Float32Array;
  rows: number;
  cols: number;
  window: OverlayWindow | null;
  colormap: string | null;
  opacity: number;
  label?: string;
}

/** renderOverlay に渡すコンテキスト（Fusion オーバーレイ等が base 画像に正確に重なるための情報）。 */
export interface OverlayRenderContext {
  /** base 画像の表示矩形。zoom/pan/fit/flip に追従。 */
  rect: ImageRect;
  /** 現在スライスの Cornerstone3D imageId（空間 Fusion 用）。 */
  imageId: string;
  /** 現在スライスのインデックスと総数（比例 Fusion フォールバック用）。 */
  index: number;
  count: number;
  /**
   * base ビューポートの ID。オーバーレイ側が `fusionProbe` へ前景値を預けるときのキー。
   * これが無いと状態バーの「値」に前景の段を出せない（base 側から前景配列が見えないため）。
   */
  viewportId: string;
}

export type RenderOverlay = (ctx: OverlayRenderContext) => React.ReactNode;

/**
 * base ビューポートの画像表示矩形（wrap 内 CSS px）を算出する。
 * 画像の四隅 index → world → canvas に変換した軸並行バウンディングボックス。
 * （回転時は厳密でないが、fit/zoom/pan/flip には追従する）
 */
function computeImageRect(vp: Types.IStackViewport): ImageRect | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const imgData = vp.getImageData() as any;
    const vtk = imgData?.imageData;
    const dims = imgData?.dimensions;
    if (!vtk || !dims) return null;
    const cols = dims[0];
    const rows = dims[1];
    // ピクセル端（-0.5 .. dim-0.5）を画像の外形とする。
    const tl = vp.worldToCanvas(utilities.transformIndexToWorld(vtk, [-0.5, -0.5, 0]));
    const tr = vp.worldToCanvas(utilities.transformIndexToWorld(vtk, [cols - 0.5, -0.5, 0]));
    const bl = vp.worldToCanvas(utilities.transformIndexToWorld(vtk, [-0.5, rows - 0.5, 0]));

    // 画像の 2 辺ベクトル（canvas 座標）。回転・反転はここに全部入っている。
    const ux = tr[0] - tl[0], uy = tr[1] - tl[1];
    const vx = bl[0] - tl[0], vy = bl[1] - tl[1];
    const width = Math.hypot(ux, uy);
    const height = Math.hypot(vx, vy);
    if (!Number.isFinite(tl[0]) || !Number.isFinite(tl[1]) || width <= 0 || height <= 0) return null;

    // 単位箱 → 平行四辺形 の線形写像。軸並行 BBox ではなく**実際の形**を返すので、
    // 回転させてもオーバーレイが画像に張り付いたままになる。
    return {
      left: tl[0],
      top: tl[1],
      width,
      height,
      linear: [ux / width, uy / width, vx / height, vy / height],
    };
  } catch {
    return null;
  }
}

/**
 * 画面に見えている画像上の範囲（H2 の `visibleRegion`）。
 *
 * <p>幾何は {@link visibleImageRegion} が持つ（cornerstone を import しない純関数なので
 * node の vitest で数値を固定できる）。ここは cornerstone から**材料を集めるだけ**。
 */
function computeVisibleRegion(vp: Types.IStackViewport): VisibleRegion | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const dims = (vp.getImageData() as any)?.dimensions;
    if (!dims) return null;
    const el = vp.element as HTMLElement | undefined;
    if (!el) return null;
    return visibleImageRegion(computeImageRect(vp), dims[0], dims[1], el.clientWidth, el.clientHeight);
  } catch {
    return null;
  }
}

/**
 * 矩形の同値判定。`setImageRect` は毎回 `computeImageRect` の新しいオブジェクトを渡すため、
 * これで弾かないと**値が同じでも再レンダが走る**（オーバーレイは rect を props で受けるので、
 * その再レンダが Fusion 側の再計算まで波及しうる）。
 */
function sameRect(a: ImageRect | null, b: ImageRect | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return nearly(a.left, b.left) && nearly(a.top, b.top)
    && nearly(a.width, b.width) && nearly(a.height, b.height)
    && nearly(a.linear[0], b.linear[0]) && nearly(a.linear[1], b.linear[1])
    && nearly(a.linear[2], b.linear[2]) && nearly(a.linear[3], b.linear[3]);
}

/**
 * ★ カメラ由来の state は「値が変わったときだけ」入れる。
 *
 * <p>`readTransform` / `computeOrientationMarkers` / `computeScaleBar` はいずれも
 * **毎回新しいオブジェクト**を返す。それをそのまま state に入れると、Cornerstone が
 * `CAMERA_MODIFIED` を投げるたびに無条件で再レンダが積まれる。1 枚のスライス表示でも
 * `setViewPresentation` は zoom / pan / rotation / flip を個別に適用してその都度
 * イベントを投げるので、スライス送りのような連続操作では更新が積み上がり、
 * React の入れ子更新の上限（50）に達して
 * `Maximum update depth exceeded` になる（実際にそうなった。スタックの発生源は
 * `onCameraModified` の `setTransform`）。
 *
 * <p>値で比較して同じなら **前の参照をそのまま返す**（React は bail out する）。
 */
/** 浮動小数の微小な揺れを同値とみなす。スライスごとの最下位ビットの差で再レンダしない。 */
function nearly(a: number, b: number, eps = 1e-6): boolean {
  return a === b || Math.abs(a - b) <= eps;
}

function sameTransform(a: ViewTransform, b: ViewTransform): boolean {
  return nearly(a.zoom, b.zoom)
    && nearly(a.pan[0], b.pan[0]) && nearly(a.pan[1], b.pan[1])
    && nearly(a.rotation, b.rotation)
    && a.flipHorizontal === b.flipHorizontal
    && a.flipVertical === b.flipVertical;
}

function sameMarkers(a: OrientationMarkers | null, b: OrientationMarkers | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.top === b.top && a.bottom === b.bottom && a.left === b.left && a.right === b.right;
}

/** 空配列は毎回作らず使い回す（新しい配列は「変化した」と誤判定される）。 */
const EMPTY_SEGMENTS: RefSegment[] = [];
const EMPTY_CIRCLES: SolidCanvasOutline[] = [];
const EMPTY_ROI_ROWS: RoiStatsCornerRow[] = [];

function sameSegments(a: RefSegment[], b: RefSegment[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const p = a[i], q = b[i];
    if (!nearly(p.x1, q.x1) || !nearly(p.y1, q.y1) || !nearly(p.x2, q.x2) || !nearly(p.y2, q.y2)
      || p.color !== q.color || p.label !== q.label) return false;
  }
  return true;
}

function sameCircles(a: SolidCanvasOutline[], b: SolidCanvasOutline[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const p = a[i], q = b[i];
    if (!nearly(p.cx, q.cx) || !nearly(p.cy, q.cy) || p.points.length !== q.points.length
      || p.color !== q.color || p.label !== q.label) return false;
    for (let k = 0; k < p.points.length; k++) {
      if (!nearly(p.points[k][0], q.points[k][0]) || !nearly(p.points[k][1], q.points[k][1])) return false;
    }
  }
  return true;
}

function sameScaleBar(a: ScaleBar | null, b: ScaleBar | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return nearly(a.lengthPx, b.lengthPx) && a.label === b.label && a.calibrated === b.calibrated;
}

/**
 * 2 つの画像が「同じ値空間か」を、DICOM 既定ウィンドウの指紋で判定する。
 *
 * <p>スタック再構築をまたいでユーザの W/L を引き継いでよいかの判断に使う。
 * 既定ウィンドウの幅が桁で違う（例 255 と 0.91）なら、それは別の値空間なので引き継がない。
 */
function sameValueSpace(
  prev: { center?: number; width?: number } | undefined,
  next: { windowCenter?: number; windowWidth?: number },
): boolean {
  const pw = prev?.width && prev.width > 0 ? prev.width : undefined;
  const nw = next.windowWidth && next.windowWidth > 0 ? next.windowWidth : undefined;
  // 両方とも既定ウィンドウを持たない（＝どちらも min/max 由来で表示される）なら同じ土俵。
  // XA のフレーム間はこれ（古い装置は WindowCenter/Width を書かない）。
  if (!pw && !nw) return true;
  // 🚨 **片側だけ持つのは「値空間が変わった」合図**。実データの XA は WindowCenter/Width を
  //    持たず min/max（0..255）で表示され、DSA 合成画像は差分用の既定ウィンドウを持つ。
  //    ここを「判定材料が無いから引き継ぐ」にすると、**0..255 の窓が対数差分（±0.7）に当たって
  //    画面が飽和する**（実機で発生し、目視で気づいた）。
  if (!pw || !nw) return false;
  const ratio = pw > nw ? pw / nw : nw / pw;
  if (ratio > 4) return false;
  const pc = prev?.center;
  const nc = next.windowCenter;
  if (pc === undefined || nc === undefined) return true;
  return Math.abs(pc - nc) <= Math.max(pw, nw);
}

/** 「範囲から自動」で、ドラッグとみなす最小の辺の長さ（px）。 */
const RANGE_PICK_MIN_PX = 3;

export function Viewer2D({
  imageIds,
  imageIndex,
  overlays,
  compact,
  height,
  fill,
  showControls = true,
  chrome = true,
  syncGroupId,
  presentationGroup,
  viewSyncEnabled,
  referenceLinesEnabled,
  crossPointTileId,
  referenceLabel,
  commandKey,
  roiContext,
  renderOverlay,
  thickSlab,
  reformat,
  presentationKey,
  refreshKey,
  pendingImages = false,
  frameStack = false,
  keyImageMarked = false,
  orientationScheme = "biped",
  scaleBar: valueScaleBar = false,
}: {
  imageIds: string[];
  imageIndex: number;
  overlays?: ViewerOverlays;
  /** グリッドセル用: ツール/状態バー/ツールバー/情報パネルを省き、画像＋オーバーレイのみ表示。 */
  compact?: boolean;
  /** 画像領域の高さ(px)。既定 512。fill=true のときは無視。 */
  height?: number;
  /** タイル表示用: 親の高さに追従して canvas を伸縮する（flex:1 レイアウト）。 */
  fill?: boolean;
  /** 画像下の操作バー（ツールボタン列）を表示するか。false で畳んで画像領域を広げる。既定 true。 */
  showControls?: boolean;
  /** false で画像外の状態バー・操作バーをすべて隠す（ポータブル版が自前の UI を使うとき）。既定 true。 */
  chrome?: boolean;
  /** 指定すると、共有ツールグループ＋camera/VOI 同期に参加（GridView リンク）。 */
  syncGroupId?: string;
  /** 表示状態ファイルの当て先の組（同じ値の 1 枚表示・分割表示のコマに当てる）。 */
  presentationGroup?: string;
  /** シリーズ Sync: true で base ビューポートをグローバル presentation+VOI synchronizer に参加させ、
   *  他タイルと W/L・Zoom・Pan・Rotation・Flip・Invert・LUT を連動させる（SliderView base 専用）。 */
  viewSyncEnabled?: boolean;
  /** リファレンスライン: true で他シリーズの現在スライス面が交差する線をこのビューに描画する。 */
  referenceLinesEnabled?: boolean;
  /** 3D ポイントの登録名（SeriesViewer のタイル ID）。無ければ点を示さない。 */
  crossPointTileId?: string;
  /** リファレンスラインのラベル（このシリーズ名。他ビューに描かれる線の凡例に使う）。 */
  referenceLabel?: string;
  /** 指定すると、この tileId をキーに画面メニュー/ツールバーからの一括コマンドに参加する（base のみ）。 */
  commandKey?: string;
  /** ROI/Mask 作成時に紐付ける患者・シリーズ・C/T コンテキスト（z は現在 imageIndex を使う）。 */
  roiContext?: Omit<ViewerContext, "z">;
  /** Fusion 等のオーバーレイを base 画像に重ねて描く。base 画像の表示矩形に追従する。 */
  renderOverlay?: RenderOverlay;
  /** ThickSlab（デジタルスライス厚）が有効か。合成スライスは単一 SOP に紐づかないため、
   *  ROI・計測の新規作成/編集ツールをブロックする（本家 Praparat 準拠）。 */
  thickSlab?: boolean;
  /**
   * 断面の向き切替（軸位・冠状・矢状）で表示中か。断面も単一 SOP に紐づかないので、ThickSlab と同じく
   * ROI・計測の新規作成/編集ツールをブロックする。
   */
  reformat?: boolean;
  /**
   * 表示の幾何の鍵。変わったら（向きが変わった）スタックの再構築をまたいだ表示状態（zoom/pan/回転/反転）を引き継がない
   * （行列数が偶然同じでも別の面なので Fit に戻す）。W/L は値空間が同じなので引き継ぐ。
   */
  presentationKey?: string;
  /**
   * imageId は同じままメタデータ（空間校正など）が変わったときに値を変えると、
   * スタックを初期化し直してメタデータを読み直す。
   */
  refreshKey?: number | string;
  /**
   * `imageIds` が空なのは**まだ来ていないから**か（true）、**そもそも無いから**か（false）。
   *
   * <p>🔴 空のスタックを一律「取得失敗」にしない。XA は backend の展開とプリウォームが
   * 終わるまでフレームを渡さない設計なので、開いた直後は必ず空で 1 回描画される。
   * ここを失敗として扱うと、**開くたびに一瞬「取得に失敗しました」が出る**（実機で指摘された）。
   * 逆に、本当に画像が無いときに待ち続けるのも嘘なので、区別は呼び出し側が持つ。
   */
  pendingImages?: boolean;
  /** スタックが時間方向のフレーム（XA・US のシネ）か。3D Wand を弾くのに使う（z を空間とみなせない）。 */
  frameStack?: boolean;
  /** 表示中の画像がキー画像として登録済みか。状態バーに ★ を出す（画像の上には重ねない）。 */
  keyImageMarked?: boolean;
  /** 方位ラベルの表記（既定 biped）。四足は QUADRUPED の検査（または設定）で、文字だけを置き換える。 */
  orientationScheme?: OrientationScheme;
  /** true で画像の右に固定幅の値スケールバー（現在の W/L 窓のカラーバー）を出す。画像領域の幅を揃えるため、ON のタイルは常に同じ幅を確保する。 */
  scaleBar?: boolean;
}) {
  const { t } = useI18n();
  // 合成スライス上でのアノテーション作成をブロックする判定を、setActiveTool から最新参照する。
  const thickSlabRef = useRef(thickSlab);
  thickSlabRef.current = thickSlab;
  const reformatRef = useRef(reformat);
  reformatRef.current = reformat;
  const presentationKeyRef = useRef(presentationKey);
  presentationKeyRef.current = presentationKey;
  /** 合成画像（ThickSlab・断面）で注釈をブロックするときの種別。無ければ null。 */
  const annotationBlockKind = (): "thickSlab" | "reformat" | null =>
    thickSlabRef.current ? "thickSlab" : reformatRef.current ? "reformat" : null;
  const ov = { text: true, caliper: true, orientation: true, ...overlays };
  const elementRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<Types.IStackViewport | null>(null);
  const viewportIdRef = useRef(`graphy-vp-${viewportSeq++}`);
  // C/T 切替などで imageIds だけ変わるときは viewport を作り直さず setStack で差し替える（メイン effect）。
  // 作り直し（disableElement → enableElement）は共有エンジン上の全タイルの描画面の配置を計算し直し、
  // 並べた他シリーズがちらつくため（実機の 2D PC の Channel 送りで発覚）。
  const liveSetupRef = useRef<LiveSetup | null>(null);
  // 差し替えは直列に流す（ドラッグ中に追い越された分は飛ばす）。未完了の件数はスライス送り effect が見る。
  const swapChainRef = useRef<Promise<void>>(Promise.resolve());
  const swapPendingRef = useRef(0);
  // 識別子は再レンダで変わるが init を再実行しないよう ref で最新を持つ。
  const imageIdsRef = useRef(imageIds);
  const frameStackRef = useRef(frameStack);
  frameStackRef.current = frameStack;
  imageIdsRef.current = imageIds;
  const indexRef = useRef(imageIndex);
  indexRef.current = imageIndex;
  const roiContextRef = useRef(roiContext);
  roiContextRef.current = roiContext;
  const commandKeyRef = useRef(commandKey);
  commandKeyRef.current = commandKey;
  // 同じスタック(imageIds)なら init を再実行しない。C/T 切替で配列が変わると再 setStack。
  // refreshKey は「imageId は同じだがメタデータが変わった」ときの明示的な再初期化トリガ
  // （空間校正の確定・解除。imageId を変えると画素キャッシュが捨てられ再デコードになるため、
  //  キーの方を変える）。
  const stackKey = `${imageIds.join("|")}#${refreshKey ?? ""}`;
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  // スライス送り先の画素がまだ未取得で待ちが発生している間だけ true。体感の一瞬の待ちで
  // 毎回チラつかせないよう、表示は一定時間の遅延読込が続いた場合のみに絞る（下の effect 参照）。
  const [sliceLoading, setSliceLoading] = useState(false);
  const [transform, setTransform] = useState<ViewTransform>(FIT_TRANSFORM);

  /**
   * ★ カメラ由来の state は「値が変わったときだけ **setState を呼ぶ**」。
   *
   * <p>関数型更新（`setX(prev => same ? prev : next)`）では再レンダは防げるが、
   * React は `dispatchSetState` の時点で更新をスケジュールするため、
   * **入れ子更新のカウントは進む**。連続操作（スライス送り）で上限 50 に達し
   * `Maximum update depth exceeded` が出た原因がこれだった。
   * 直前値を ref に持ち、同値なら setState 自体を呼ばない。
   */
  const lastTransformRef = useRef<ViewTransform>(FIT_TRANSFORM);
  const lastMarkersRef = useRef<OrientationMarkers | null>(null);
  const lastScaleBarRef = useRef<ScaleBar | null>(null);
  const lastImageRectRef = useRef<ImageRect | null>(null);

  const applyTransformState = useCallback((next: ViewTransform) => {
    if (sameTransform(lastTransformRef.current, next)) return;
    lastTransformRef.current = next;
    setTransform(next);
  }, []);
  const applyMarkersState = useCallback((next: OrientationMarkers | null) => {
    if (sameMarkers(lastMarkersRef.current, next)) return;
    lastMarkersRef.current = next;
    setMarkers(next);
  }, []);
  const applyScaleBarState = useCallback((next: ScaleBar | null) => {
    if (sameScaleBar(lastScaleBarRef.current, next)) return;
    lastScaleBarRef.current = next;
    setScaleBar(next);
  }, []);
  const applyImageRectState = useCallback((next: ImageRect | null) => {
    if (sameRect(lastImageRectRef.current, next)) return;
    lastImageRectRef.current = next;
    setImageRect(next);
  }, []);
  const [info, setInfo] = useState<ImageInfo | null>(null);
  // 色に直せない画素の画像は読み込まず、理由を画像の場所と画像情報に出す（viewer/colorPixelGate.ts）。
  const colorProblem = useColorProblem(imageIds[imageIndex]);
  const infoRef = useRef<ImageInfo | null>(null);
  const [sample, setSample] = useState<PixelSample | null>(null);
  // 画像を送って、次の画像がまだ読めない間。値は「—」にする（位置は出したままにする）。
  const [valueUnread, setValueUnread] = useState(false);
  // Fusion 中はカーソル値を二段（前景／背景）で出す。前景の値は base 画像からは読めないので、
  // オーバーレイ側が `fusionProbe` に預けたものを読む。`fusionActive` はオーバーレイの有無、
  // `fgSample` はカーソル位置の前景値（前景が無い画素なら null）。
  const [fusionActive, setFusionActive] = useState(false);
  const [fgSample, setFgSample] = useState<FusionProbeSample | null>(null);
  // フィルタ層（LoG の派生画像の色分け重ね）ごとのカーソル値。層が無ければ空。
  const [layerSamples, setLayerSamples] = useState<{ label: string; value: number | null }[]>([]);
  const [markers, setMarkers] = useState<OrientationMarkers | null>(null);
  const [scaleBar, setScaleBar] = useState<ScaleBar | null>(null);
  // base 画像の表示矩形（renderOverlay 用）。zoom/pan/fit に追従して更新。
  const [imageRect, setImageRect] = useState<ImageRect | null>(null);
  // プラグインの値マップ（H4a）。imageId で束ねて、そのスライスを見ているときだけ描く。
  const [pluginOverlay, setPluginOverlay] = useState<PluginOverlayState | null>(null);
  const pluginOverlayRef = useRef<PluginOverlayState | null>(null);
  pluginOverlayRef.current = pluginOverlay;
  // ⚠ ref ではなく state で持つ: オーバーレイのキャンバスは `imageRect` が確定した後の
  // レンダで初めてマウントされるため、ref にすると「描画 effect が先に走って ref が null →
  // deps が変わらず再実行されない」で**空のキャンバスが乗ったまま**になる（実機検証で踏んだ）。
  // callback ref なら要素のマウントで state が変わり、描画 effect が確実に走る。
  const [overlayCanvas, setOverlayCanvas] = useState<HTMLCanvasElement | null>(null);
  // onCameraModified の古いクロージャ問題を避けるため ref で最新の有無を参照。
  const renderOverlayRef = useRef(renderOverlay);
  renderOverlayRef.current = renderOverlay;
  // ライブの WW/WL（左ドラッグで変更。モダリティ値=HU 等の単位）。
  const [voi, setVoi] = useState<{ ww: number; wc: number } | null>(null);
  // 右の Image Info パネルの表示。Off で画像をその領域まで広げる。
  const [showInfo, setShowInfo] = useState(false);
  // 表示状態の Undo/Redo（クライアント側履歴。DICOM 不要）。
  const historyRef = useRef<ViewSnapshot[]>([]);
  const histIdxRef = useRef(-1);
  // 窓の出自（viewer/windowSource.ts。要素が持ち、ここは表示の写し）と、「既定に戻す」で戻る窓。
  const [wlSource, setWlSource] = useState<WindowSourceState | null>(null);
  const defaultWindowRef = useRef<{ range: VoiRange; source: WindowSourceState } | null>(null);
  const applyingHistRef = useRef(false);
  const captureTimerRef = useRef<number | null>(null);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [inverted, setInverted] = useState(false);
  // 階調関数（viewer/tileTone.ts）。選択は保存せず、同じシリーズの間だけ保つ。
  const [toneState, setToneState] = useState<ToneState | null>(null);
  const toneRef = useRef<TileTone | null>(null);
  const toneReadyRef = useRef(false);
  const toneSeriesRef = useRef<string | undefined>(undefined);
  // 読み込みが終わる前に届いた表示状態の指定。
  const pendingPresentationRef = useRef<PresentationDisplay | null>(null);
  const applyDisplayRef = useRef<((display: PresentationDisplay) => void) | null>(null);
  const toneOf = (): TileTone => {
    toneRef.current ??= new TileTone({
      viewport: () => (viewportRef.current as unknown as ToneViewport | null) ?? null,
      image: () => {
        const vp = viewportRef.current;
        const imageId = vp?.getCurrentImageId?.() ?? imageIdsRef.current[indexRef.current];
        if (!vp || !imageId) return null;
        const inf = readImageInfo(imageId);
        // ThickSlab の合成画像はファイルの中身を持たないので、中心のスライスの表を使う。
        const lut = voiLutOf(thickSlabSourceImageId(imageId));
        return {
          fn: headerVoiFunction(imageId),
          lut,
          hasLut: !!lut,
          hasWindow: inf.windowCenter !== undefined && inf.windowWidth !== undefined,
          // カラー LUT の使用中・カラー画像・差分画像は線形に固定する。
          locked: isColorImage(inf) || !!dsaNativeImageId(imageId) || readColormapName(vp, [GRAY_COLORMAP, GRAY_COLORMAP_M1]) !== null,
        };
      },
      onChange: () => {
        const tone = toneRef.current;
        const vp = viewportRef.current;
        if (!tone || !vp) return;
        setToneState(tone.state());
        // 表しか無い画像の既定は DICOM の表なので、窓の出自は DICOM。
        if (tone.tone === "voilut" && getWindowSource(vp.element)?.origin === "computed") {
          setWindowSource(vp.element, { origin: "header" });
        }
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const range = (vp.getProperties() as any)?.voiRange;
        if (range) showVoi(range);
        notifyTone();
      },
    });
    return toneRef.current;
  };
  // スタック再構築（C/T 切替・ThickSlab の ON/OFF・厚み変更）をまたいで表示状態（zoom/pan/rotation/
  // flip＋VOI）を維持するための退避。setStack はカメラをリセットするため、同一シリーズ幾何
  // （rows/cols/modality 一致）のときだけ再適用する（別シリーズには持ち越さない）。
  const lastViewRef = useRef<{
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    pres: any;
    voi: { lower: number; upper: number } | null;
    source: WindowSourceState | null;
    /** `voi` を当てたときの階調（範囲の約束）。 */
    tone?: Tone;
    rows?: number;
    cols?: number;
    modality?: string;
    /** 表示の幾何の鍵（`presentationKey`）。違えば引き継がない。 */
    presentationKey?: string;
    /** DICOM 既定ウィンドウ（＝画素の値空間の指紋）。VOI を引き継いでよいかの判定に使う。 */
    defaultWindow?: { center?: number; width?: number };
  } | null>(null);
  // Pan モード: ON で左ドラッグ=パン、OFF で左ドラッグ=W/L。中・右ボタンのツールは設定（mouseBindings.ts。既定は中=パン・右=ズーム）。
  const [panMode, setPanMode] = useState(false);
  // 現在このタイルの左ドラッグに割り当てられている論理ツール（グローバルツールバー or per-tile 切替で更新）。
  const activeToolRef = useRef<string>(WindowLevelTool.toolName);
  /**
   * 選択中ツールの再適用口。**スタック（C/T）が変わるとツールグループを作り直す**ため、
   * 選んでいた計測ツールが既定（W/L）へ戻ってしまう。メニューの表示は選んだままなので、
   * 利用者には「ツールが効かなくなった」ようにしか見えない（実データの検証で発覚）。
   */
  const setActiveToolRef = useRef<((toolName: string) => void) | null>(null);
  // リファレンスライン: 他シリーズの現在スライス面がこのビューと交差する線分（CSS px）。
  const [refSegments, setRefSegments] = useState<RefSegment[]>([]);
  const refLinesEnabledRef = useRef(referenceLinesEnabled);
  refLinesEnabledRef.current = referenceLinesEnabled;
  // シリーズ Sync 参加状態（invert/LUT の直接ブロードキャスト判定用。applyLut が useCallback で
  // stale クロージャになるため ref で最新を参照）。
  const viewSyncEnabledRef = useRef(viewSyncEnabled);
  viewSyncEnabledRef.current = viewSyncEnabled;
  // onCameraModified（init effect 内・stackKey 依存）から最新の再計算関数を呼ぶための間接参照。
  const recomputeRefLinesRef = useRef<() => void>(() => {});

  /**
   * ★ 参照線・球断面円も「値が変わったときだけ setState を呼ぶ」。
   *
   * <p>`bumpReference()` は **カメライベントのたびに全ビューポートの購読者を叩く**。
   * ここで `setState(prev => same ? prev : prev)` の形にしていると、再レンダは
   * 防げても `dispatchSetState` は毎回走り、入れ子更新のカウントだけが積まれて
   * スライス送りで `Maximum update depth exceeded` に達する（実際にここが原因だった）。
   * 直前値を ref で持ち、同値なら setState を呼ばない。
   */
  const lastSliceLoadingRef = useRef(false);
  const applySliceLoading = useCallback((next: boolean) => {
    if (lastSliceLoadingRef.current === next) return;
    lastSliceLoadingRef.current = next;
    setSliceLoading(next);
  }, []);
  const lastRefSegmentsRef = useRef<RefSegment[]>(EMPTY_SEGMENTS);
  const applyRefSegments = useCallback((next: RefSegment[]) => {
    if (sameSegments(lastRefSegmentsRef.current, next)) return;
    lastRefSegmentsRef.current = next;
    setRefSegments(next);
  }, []);
  const lastSphereCirclesRef = useRef<SolidCanvasOutline[]>(EMPTY_CIRCLES);
  const applySphereCircles = useCallback((next: SolidCanvasOutline[]) => {
    if (sameCircles(lastSphereCirclesRef.current, next)) return;
    lastSphereCirclesRef.current = next;
    setSphereCircles(next);
  }, []);

  /** このビューに描く他シリーズの参照線分を再計算する。enabled でなければクリア。 */
  const recomputeRefLines = useCallback(() => {
    const v = viewportRef.current;
    if (!v || !refLinesEnabledRef.current) {
      applyRefSegments(EMPTY_SEGMENTS);
      return;
    }
    applyRefSegments(computeReferenceSegments(viewportIdRef.current, v));
  }, []);
  recomputeRefLinesRef.current = recomputeRefLines;

  // 3D ポイント: このタイルに描く印（画面座標）。状態は crossPoint.tileStatusFor（患者座標の判定）。
  const [crossMarker, setCrossMarker] = useState<{ status: TileStatus; x: number; y: number } | null>(null);
  const crossTileIdRef = useRef(crossPointTileId);
  crossTileIdRef.current = crossPointTileId;
  const recomputeCrossRef = useRef<() => void>(() => {});
  const recomputeCross = useCallback(() => {
    const v = viewportRef.current;
    const tid = crossTileIdRef.current;
    const cp = getCrossPoint();
    if (!v || !tid || !cp) {
      setCrossMarker((m) => (m === null ? m : null));
      return;
    }
    const status = tileStatusFor(tid);
    if (status.kind === "none" || status.kind === "nogeom" || (status.kind === "foreign" && !status.samePatient)) {
      setCrossMarker((m) => (m === null ? m : null));
      return;
    }
    let x = 0;
    let y = 0;
    if (status.kind === "on") {
      try {
        const wp = crossPointForTile(tid) ?? cp.p;
        const c = v.worldToCanvas(wp as unknown as Types.Point3);
        x = c[0];
        y = c[1];
      } catch {
        setCrossMarker((m) => (m === null ? m : null));
        return;
      }
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        setCrossMarker((m) => (m === null ? m : null));
        return;
      }
    }
    setCrossMarker((m) => {
      if (m && m.status.kind === status.kind && Math.abs(m.x - x) < 0.01 && Math.abs(m.y - y) < 0.01
        && (m.status.kind !== "off" || (status.kind === "off" && Math.abs(m.status.distMm - status.distMm) < 0.05))) return m;
      return { status, x, y };
    });
  }, []);
  recomputeCrossRef.current = recomputeCross;

  // パラメトリック 3D 球のライブ断面円プレビュー（現在スライス/scope で交差する円）。
  const [sphereCircles, setSphereCircles] = useState<SolidCanvasOutline[]>([]);
  const recomputeSpheresRef = useRef<() => void>(() => {});
  const recomputeSpheres = useCallback(() => {
    const v = viewportRef.current;
    const ctx = roiContextRef.current;
    if (!v || !ctx || compact || syncGroupId) {
      applySphereCircles(EMPTY_CIRCLES);
      return;
    }
    const out: SolidCanvasOutline[] = [];
    for (const s of listRoi3d()) {
      // solid の c/t は ROI の scope と同じ座標（時間連結では元シリーズの t=0）。未指定は全て。
      if (!matchScope({ seriesUid: s.seriesUid, c: s.c ?? "all", t: s.t ?? "all" }, ctx)) continue;
      const c = solidCanvasOutline(v, s, ctx.c, ctx.phases ? 0 : ctx.t);
      if (c) out.push(c);
    }
    applySphereCircles(out);
  }, [compact, syncGroupId]);
  recomputeSpheresRef.current = recomputeSpheres;

  // ROI 統計の隅一覧（placement="corner"）。表と ROI の対応を付けるため #n バッジも出す。
  const statsDisplay = useRoiStatsDisplay();
  const statsDisplayRef = useRef(statsDisplay);
  statsDisplayRef.current = statsDisplay;
  const [roiStatRows, setRoiStatRows] = useState<RoiStatsCornerRow[]>(EMPTY_ROI_ROWS);
  const lastRoiStatRowsRef = useRef<RoiStatsCornerRow[]>(EMPTY_ROI_ROWS);
  const applyRoiStatRows = useCallback((next: RoiStatsCornerRow[]) => {
    if (sameCornerRows(lastRoiStatRowsRef.current, next)) return;
    lastRoiStatRowsRef.current = next;
    setRoiStatRows(next);
  }, []);
  const recomputeRoiStatRowsRef = useRef<() => void>(() => {});
  const recomputeRoiStatRows = useCallback(() => {
    const v = viewportRef.current;
    if (!v || statsDisplayRef.current.placement !== "corner") {
      applyRoiStatRows(EMPTY_ROI_ROWS);
      return;
    }
    const imageId = imageIdsRef.current[indexRef.current] ?? null;
    applyRoiStatRows(buildRoiStatsCornerRows(v as unknown as { worldToCanvas: (w: number[]) => number[] }, imageId, t));
  }, [applyRoiStatRows, t]);
  recomputeRoiStatRowsRef.current = recomputeRoiStatRows;
  // 統計の更新・表示モードの変更・スライス送りで作り直す（カメラ追従は onCameraModified 側）。
  useEffect(() => {
    recomputeRoiStatRows();
    return subscribeRoiStats(() => recomputeRoiStatRowsRef.current());
  }, [recomputeRoiStatRows, statsDisplay, imageIndex, stackKey]);

  // （未検証: ThickSlab も同じ構造で、すでに選択中の ROI ツールが残る可能性がある。ここでは断面だけを扱う。）
  // 断面（再構成）に入った時点で、選択中の ROI・計測・ブラシ系ツールを W/L に戻す。
  // 「ツールを選ぶ」操作は断面中ブロックされるが、すでに選ばれているツールは残り、断面の上に ROI が作れてしまう
  // （実機で 2 件作れた）。画面のツールバーの強調も揃うよう、Pan と同じく requestTool 経由で切り替える。
  useEffect(() => {
    if (!reformat || !BLOCKING_TOOLS.has(activeToolRef.current)) return;
    if (!requestTool(WindowLevelTool.toolName)) setActiveToolRef.current?.(WindowLevelTool.toolName);
  }, [reformat]);

  /** 左ドラッグの割り当てを Pan↔W/L で切り替える。 */
  const togglePan = () => {
    // ROI/描画/セグメンテーション系ツールが有効な間は、画面のツールバーで Pan を選んだのと同じに
    // 切り替える（全タイル共通のモード。画面のツールバーの強調も Pan になる）。
    // 画面が無い文脈（requestTool が false）では、このタイルだけを Pan にする。
    if (BLOCKING_TOOLS.has(activeToolRef.current)) {
      if (!requestTool(PanTool.toolName)) setActiveToolRef.current?.(PanTool.toolName);
      return;
    }
    const tg = ToolGroupManager.getToolGroup(`${viewportIdRef.current}-tg`);
    const next = !panMode;
    if (tg) {
      try {
        // 左=Pan（ON）／W/L（OFF）。中・右は設定のツール。2 本指タッチの Zoom は常に残る。
        applyMouseBindings(tg, PRIMARY_TOOLS, next ? PanTool.toolName : WindowLevelTool.toolName, getMouseBindings(), { touchZoom: true });
      } catch {
        /* ツールグループ未準備時は無視 */
      }
    }
    activeToolRef.current = next ? PanTool.toolName : WindowLevelTool.toolName;
    setPanMode(next);
  };

  /** 状態バーの W/L を、表示中の階調関数の式で出す。 */
  const showVoi = (range: WindowRange) => {
    const vp = viewportRef.current;
    const w = windowFromRange(range, vp ? voiFunctionOfViewport(vp) : "LINEAR");
    setVoi({ ww: w.width, wc: w.center });
  };

  /** 窓が機能グループにある画像は、表示中のフレームの窓にする。frameWindowFollow.ts */
  const followWindow = (imageId: string | undefined) => {
    const vp = viewportRef.current;
    const range = vp && followFrameWindow(vp, viewportIdRef.current, imageId);
    if (!vp || !range) return;
    repairColorFunction(vp as unknown as RepairableViewport);
    vp.render();
    showVoi(range);
  };

  // --- Undo/Redo（zoom/pan/rotate/flip/VOI のスナップショット） ---
  const snapshot = (): ViewSnapshot | null => {
    const vp = viewportRef.current;
    if (!vp) return null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const range = (vp.getProperties() as any)?.voiRange ?? null;
    return { transform: readTransform(vp), voi: range, source: getWindowSource(vp.element), tone: toneOf().snapshot() };
  };
  const updateUndoRedo = () => {
    setCanUndo(histIdxRef.current > 0);
    setCanRedo(histIdxRef.current < historyRef.current.length - 1);
  };
  const captureHistory = () => {
    if (applyingHistRef.current) return;
    const s = snapshot();
    if (!s) return;
    const h = historyRef.current;
    h.length = histIdxRef.current + 1; // redo 側を破棄
    h.push(s);
    if (h.length > 50) h.shift();
    histIdxRef.current = h.length - 1;
    updateUndoRedo();
  };
  const scheduleCapture = () => {
    if (applyingHistRef.current) return;
    if (captureTimerRef.current) window.clearTimeout(captureTimerRef.current);
    captureTimerRef.current = window.setTimeout(captureHistory, 350);
  };
  const applySnapshot = (s: ViewSnapshot | undefined) => {
    const vp = viewportRef.current;
    if (!vp || !s) return;
    applyingHistRef.current = true;
    if (captureTimerRef.current) window.clearTimeout(captureTimerRef.current);
    applyTransform(vp, s.transform);
    if (s.voi) {
      if (s.source) setWindowSource(vp.element, s.source);
      if (s.tone) toneOf().restore(s.tone, s.voi);
      else vp.setProperties({ voiRange: s.voi });
      vp.render();
      showVoi(s.voi);
      followWindow(vp.getCurrentImageId?.());
    }
    applyTransformState(readTransform(vp));
    window.setTimeout(() => {
      applyingHistRef.current = false;
    }, 0);
  };
  const undo = () => {
    if (histIdxRef.current > 0) {
      histIdxRef.current -= 1;
      applySnapshot(historyRef.current[histIdxRef.current]);
      updateUndoRedo();
    }
  };
  const redo = () => {
    if (histIdxRef.current < historyRef.current.length - 1) {
      histIdxRef.current += 1;
      applySnapshot(historyRef.current[histIdxRef.current]);
      updateUndoRedo();
    }
  };
  const toggleInvert = () => {
    const vp = viewportRef.current;
    if (!vp) return;
    // カラー(RGB)画像は階調反転を適用しない（Cornerstone3D が invert を解釈できずエラーになる）。
    if (isColorImage(infoRef.current)) return;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const cur = Boolean((vp.getProperties() as any)?.invert);
    try {
      vp.setProperties({ invert: !cur });
      vp.render();
      setInverted(!cur);
      // シリーズ Sync 中は他シリーズへ invert を伝播（VOI synchronizer は stack の invert を運ばない）。
      if (viewSyncEnabledRef.current) {
        broadcastSeriesProperties(viewportIdRef.current, { invert: !cur });
      }
    } catch {
      /* 反転非対応の画像は無視 */
    }
  };

  // ── LUT / カラーマップ ─────────────────────────────────────────

  const [showLutDialog, setShowLutDialog] = useState(false);
  const [activeLutName, setActiveLutName] = useState<string | null>(null);
  // 現在適用中の LUT データ（r/g/b を含む全体）。Fusion への LUT 引き継ぎ用に保持。
  const lutDataRef = useRef<LutData | null>(null);
  // スケールバーの再描画用（ref は再描画を起こさないので、適用中の LUT を state にも持つ）。
  const [barLut, setBarLut] = useState<LutData | null>(null);
  const barCanvasRef = useRef<HTMLCanvasElement>(null);

  /** LUT データを Cornerstone3D に登録して適用する。null でグレースケールにリセット。 */
  // `local` は、このタイルだけに当てる（同期した相手へ伝えない）。
  const applyLut = useCallback((lut: LutData | null, local = false) => {
    const vp = viewportRef.current;
    if (!vp) return;
    // カラー(RGB)画像には LUT(カラーマップ)を適用しない。
    if (isColorImage(infoRef.current)) return;
    lutFromDefaultRef.current = false;
    const share = viewSyncEnabledRef.current && !local;
    lutDataRef.current = lut; // Fusion への引き継ぎ用に保持。
    userLutRef.current = null; // 通常の LUT・グレースケールに切り替えたら、自作 LUT の引き継ぎは外す
    setBarLut(lut);
    if (lut === null) {
      // グレースケールにリセット。Cornerstone は setProperties({colormap: undefined}) を no-op
      // とするため解除できない。そこで**線形グレースケール colormap を明示適用**して戻す。
      // （スライス変更時の colormap 再適用・シリーズ Sync とも整合する。）
      const mono1 = isMono1(infoRef.current);
      const grayName = mono1 ? GRAY_COLORMAP_M1 : GRAY_COLORMAP;
      if (!utilities.colormap.getColormap(grayName)) {
        const grayPoints: number[] = [];
        for (let i = 0; i < 256; i++) grayPoints.push(i / 255, i / 255, i / 255, i / 255);
        utilities.colormap.registerColormap({ ColorSpace: "RGB", Name: grayName, RGBPoints: mono1 ? reverseRgbPoints(grayPoints) : grayPoints });
      }
      vp.setProperties({ colormap: { name: grayName } });
      vp.render();
      setActiveLutName(null);
      if (share) {
        broadcastSeriesProperties(viewportIdRef.current, { colormap: { name: grayName } });
      }
      return;
    }
    const mono1 = isMono1(infoRef.current);
    const colormapName = `${LUT_COLORMAP_PREFIX}${lut.name}${mono1 ? MONO1_TAG : ""}`;
    // まだ登録されていなければ登録する（MONOCHROME1 は色の並びを反転）
    if (!utilities.colormap.getColormap(colormapName)) {
      const rgbPoints: number[] = [];
      for (let i = 0; i < 256; i++) {
        rgbPoints.push(i / 255, lut.r[i] / 255, lut.g[i] / 255, lut.b[i] / 255);
      }
      utilities.colormap.registerColormap({
        ColorSpace: "RGB",
        Name: colormapName,
        RGBPoints: mono1 ? reverseRgbPoints(rgbPoints) : rgbPoints,
      });
    }
    vp.setProperties({ colormap: { name: colormapName } });
    vp.render();
    setActiveLutName(lut.name);
    // シリーズ Sync 中は他シリーズへ LUT を伝播（colormap は global 登録済みなので名前で適用可能）。
    if (share) {
      broadcastSeriesProperties(viewportIdRef.current, { colormap: { name: colormapName } });
    }
  }, []);

  // PET の既定の色（設定 `viewer.petDefaultLut`）。シリーズを開いたときに 1 回だけ当てる。
  const lutFromDefaultRef = useRef(false);
  const petLutSeriesRef = useRef<string | undefined>(undefined);
  const applyPetDefaultLut = (modality: string | undefined, isDead: () => boolean) => {
    const series = seriesUidOf(imageIdsRef.current[0] ?? "") ?? imageIdsRef.current[0];
    if (!series || series === petLutSeriesRef.current) return;
    petLutSeriesRef.current = series;
    // 別のシリーズへ差し替わったときに、前の PET の既定の色を残さない。
    if (lutFromDefaultRef.current) applyLut(null, true);
    if (modality !== "PT") return;
    void fetchSettings()
      .then(async (settings) => {
        const name = settings["viewer.petDefaultLut"];
        if (!name) return;
        const data = await fetchLutData(name);
        // 読み込みの間に、別のシリーズになった・利用者が色を選んだときは当てない。
        if (isDead() || petLutSeriesRef.current !== series || lutDataRef.current || userLutRef.current) return;
        applyLut(data, true);
        lutFromDefaultRef.current = true;
      })
      .catch(() => {
        /* 読めなければグレーのまま */
      });
  };
  const userLutSeq = useRef(0);
  const userLutRef = useRef<{ lut: UserLut; range: { lo: number; hi: number } } | null>(null);
  /** 自作 LUT（階調カーブ＋色帯）を適用する。W/L は LUT の横軸の範囲に合わせる（SUV は voiRange の単位へ戻す）。 */
  const applyUserLut = useCallback((lut: UserLut, range: { lo: number; hi: number }) => {
    const vp = viewportRef.current;
    if (!vp || isColorImage(infoRef.current) || !(range.hi > range.lo)) return;
    const imageId = imageIdsRef.current[indexRef.current];
    const scale = (imageId ? suvForImageId(imageId)?.scale : undefined) || 1;
    const mono1 = isMono1(infoRef.current);
    const colormapName = `${LUT_COLORMAP_PREFIX}${lut.name}${USER_LUT_TAG}${lut.rev}.${++userLutSeq.current}${mono1 ? MONO1_TAG : ""}`;
    utilities.colormap.registerColormap({
      ColorSpace: "RGB",
      Name: colormapName,
      // MONOCHROME1 は出力の白黒だけを反転する（x を反転すると、帯の位置がエディタの値と左右反対に出る）
      RGBPoints: rgbPoints2D(lut, range.lo, range.hi, { invert: mono1 }),
    });
    lutFromDefaultRef.current = false;
    setWindowSource(vp.element, { origin: "user" });
    vp.setProperties({
      colormap: { name: colormapName },
      voiRange: { lower: range.lo / scale, upper: range.hi / scale },
    });
    vp.render();
    const baked = toLutData(lut, range.lo, range.hi);
    userLutRef.current = { lut, range };
    lutDataRef.current = baked;
    setBarLut(baked);
    setActiveLutName(lut.name);
    if (viewSyncEnabledRef.current) {
      broadcastSeriesProperties(viewportIdRef.current, { colormap: { name: colormapName } });
    }
  }, []);

  // スケールバーの色帯。LUT・階調反転が変わるたびに 1×256 の canvas を描き直す（高さは CSS で伸ばす）。
  useEffect(() => {
    const cv = barCanvasRef.current;
    const ctx = valueScaleBar ? cv?.getContext("2d") : null;
    if (!cv || !ctx) return;
    scaleBarColors(barLut, inverted).forEach((c, y) => {
      ctx.fillStyle = c;
      ctx.fillRect(0, y, 1, 1);
    });
  }, [valueScaleBar, barLut, inverted]);

  // 現在適用中の LUT データ（Fusion へ引き継ぐため）。
  // 自動で当てた PET の既定の色は渡さない（2D の表示だけの色）。
  const getLutData = (): LutData | null => (lutFromDefaultRef.current ? null : lutDataRef.current);
  const getUserLut = () => userLutRef.current;

  useEffect(() => {
    let disposed = false;
    const element = elementRef.current;
    if (!element) return;
    const viewportId = viewportIdRef.current;
    const toolGroupId = `${viewportId}-tg`;
    let resizeObserver: ResizeObserver | null = null;
    let removeSelectionGestures: (() => void) | undefined;

    // カーソル位置の輝度値（モダリティ値=HU 等）を読む。tools の入力は妨げない（受動的）。
    let pointer: { x: number; y: number } | null = null;
    // 読み込みが済んで表示されている画像（STACK_NEW_IMAGE）と、値を読んだ画像。
    let loadedId: string | undefined;
    let sampledId: string | undefined;
    const sampleAt = (info: ImageInfo) => {
      const v = viewportRef.current as Types.IStackViewport | null;
      if (!v || !pointer) return;
      const shownId = v.getCurrentImageId?.();
      const readable = shownId === loadedId;
      sampledId = readable ? shownId : undefined;
      setValueUnread(!readable);
      const rect = element.getBoundingClientRect();
      const s = sampleAtCanvas(v, [pointer.x - rect.left, pointer.y - rect.top], info);
      setSample(s);
      // 前の画像で作った前景の値は読まない。
      const ofShown = (data: ReturnType<typeof getFusionProbeData>) =>
        data && (!data.baseImageId || data.baseImageId === shownId) ? data : null;
      // 前景（Fusion オーバーレイ）の値。base の連続 index 座標で引く。
      const probe = ofShown(getFusionProbeData(viewportId));
      setFgSample(s && probe ? sampleFusionValue(probe, s.fx, s.fy, info.columns ?? 0, info.rows ?? 0) : null);
      const layers = getLayerProbes(viewportId);
      setLayerSamples(layers.length === 0 ? [] : layers.map(({ data }) => {
        const v = s ? sampleFusionValue(ofShown(data), s.fx, s.fy, info.columns ?? 0, info.rows ?? 0) : null;
        return { label: data?.label ?? "", value: v ? v.value : null };
      }));
    };
    const onMove = (e: MouseEvent) => {
      pointer = { x: e.clientX, y: e.clientY };
      if (infoRef.current) sampleAt(infoRef.current);
    };
    // 画像を送り始めた。読めるようになるまで値は出さない。
    const onPreStackNewImage = () => {
      sampledId = undefined;
      if (pointer) setValueUnread(true);
    };
    // 新しい画像を描いた後と、前景の値が差し替わった後に、カーソルを動かさなくても読み直す。
    const resample = () => {
      const id = (viewportRef.current as Types.IStackViewport | null)?.getCurrentImageId?.();
      if (id && pointer) sampleAt(readImageInfo(id));
    };
    const onImageRendered = () => {
      const id = (viewportRef.current as Types.IStackViewport | null)?.getCurrentImageId?.();
      if (id && id === loadedId && id !== sampledId) resample();
    };
    let unsubscribeProbe: (() => void) | undefined;
    const onLeave = () => {
      pointer = null;
      setSample(null);
      setFgSample(null);
      setLayerSamples([]);
      // ブラシ（消しゴム）の円は上流が最後のマウス位置に残す。別のタイル・別のシリーズへ移ったら消す。
      try {
        const brush = ToolGroupManager.getToolGroup(`${viewportIdRef.current}-tg`)?.getToolInstance(BrushTool.toolName) as { disableCursor?: () => void } | undefined;
        if (brush?.disableCursor) {
          brush.disableCursor();
          csToolsUtilities.triggerAnnotationRenderForViewportIds([viewportIdRef.current]);
        }
      } catch {
        /* ツールグループ未準備・破棄済みなら何もしない */
      }
    };
    // 塗り系ツールは、○（編集対象）の ROI を載せているタイルでだけ使える。別のタイルの左ボタンは上流へ渡さない。
    const onEditGate = (e: MouseEvent) => {
      const tool = activeToolRef.current ?? "";
      if (e.button !== 0 || !SEG_EDIT_TOOLS.has(tool)) return;
      if (isEditTargetOnViewport(viewportIdRef.current)) {
        // 塗り先は、上流が mousedown を受ける前にここで決める（ブラシと Scissors は押した瞬間に読む）。
        const kind = tool === BrushTool.toolName ? "brush" : tool === ERASER_TOOL_ID ? "eraser"
          : tool === SCISSORS_TOOL_ID ? "scissors" : tool === LEVELSET2D_TOOL_ID ? "levelset" : "wand";
        const start = paintStartOf(kind, getScissors().op);
        if (start === "self") return;
        const ready = start === "paint"
          ? ensurePaintTarget(viewportIdRef.current, imageIdsRef.current)
          : activatePaintTarget(viewportIdRef.current, imageIdsRef.current);
        // 消す相手が無いときは上流へ渡さない（Scissors は塗り先が無いと例外のあと描けなくなる）。
        if (!ready) e.stopPropagation();
        else if (kind === "brush" || kind === "eraser") {
          // 上流のブラシは、押した瞬間の 1 打に「マウスを乗せた時の塗り先」を使う。いま決めた塗り先で作り直す
          // （しないと、塗り ROI を作った回・塗り先が変わった回の 1 打が黙って捨てられる）。
          const brush = ToolGroupManager.getToolGroup(`${viewportIdRef.current}-tg`)?.getToolInstance(tool) as
            | { updateCursor?: (evt: unknown) => void }
            | undefined;
          const shown = vp();
          const rect = shown?.getCanvas().getBoundingClientRect();
          if (brush?.updateCursor && rect) {
            brush.updateCursor({ detail: { element: shown?.element, currentPoints: { canvas: [e.clientX - rect.left, e.clientY - rect.top] } } });
          }
        }
        return;
      }
      e.stopPropagation();
      const now = Date.now();
      if (now - lastEditGateToastAt > 2500) {
        lastEditGateToastAt = now;
        emitToast(t("viewer2d.tool.editTargetElsewhere"));
      }
    };
    // フォーカス中タイルを記録（ROI マネージャの「＋新規マスク」対象）。
    const onFocusPointerDown = () => {
      noteSegViewport(viewportIdRef.current, imageIdsRef.current);
      // ROI の貼り付け先（宛先が 1 つに定まらないと困る操作）にも同じ「直近に触ったタイル」を使う。
      noteFocusedTile(commandKeyRef.current);
    };

    /**
     * ROI（計測注釈）作成完了時に、このビューポートの現在コンテキストでメタ（患者・scope）を紐付ける。
     *
     * <p>🚨 **この購読は `eventTarget`（グローバル）に付ける。** 上流の
     * `_triggerAnnotationCompleted` は `triggerEvent(eventTarget, …)` で投げており、
     * **element には飛ばない**（`@cornerstonejs/tools` の `annotation/helpers/state.js`）。
     * element に付けていたので**一度も発火しておらず、描いた ROI に scope も patientKey も
     * 付いていなかった**（2026-09-10 に実機のスクリーンショットで発覚——ROI マネージャの
     * 行に ZCT チップが出ず、貼り付けた ROI にだけ出ていた）。
     *
     * <p>グローバルなので**全タイルの Viewer2D に届く**。自分のスタックに属する注釈だけを
     * 拾う（そうしないと別タイルの ROI に、いま自分が見ている scope を書いてしまう）。
     */
    const onAnnotationDone = (evt: Event) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const ann = (evt as any)?.detail?.annotation;
      const uid = ann?.annotationUID as string | undefined;
      const refId = ann?.metadata?.referencedImageId as string | undefined;
      if (!uid || !refId || !imageIdsRef.current.includes(refId)) return;
      const ctx = getViewerContext(viewportIdRef.current);
      if (!ctx) return;
      // 空間の連結は表示中の Z の元シリーズ、時間の連結は表示中の時相の元シリーズ（t=0）に紐づける。
      const src = ctx.phases ? undefined : ctx.sourceAt?.(ctx.z, ctx.t);
      const sc = { ...scopeBaseOf(ctx), ...src, z: ctx.z, c: ctx.c };
      // 作った直後の点 ROI（このハンドラの初回）だけ、名前が空なら P1, P2… を付ける（編集の完了では付けない・手で付けた名前は上書きしない）。
      const firstCompletion = getRoiMaskMeta(uid)?.scope === undefined;
      setRoiMaskMeta(uid, { patientKey: ctx.patientKey, seriesLabel: ctx.seriesLabel, scope: sc, origin: sc });
      if (firstCompletion && ann?.metadata?.toolName === POINT_ROI_TOOL_NAME && !getRoiMaskMeta(uid)?.label?.trim()) {
        const mine = new Set(imageIdsRef.current);
        const labels = (csAnnotation.state.getAllAnnotations() as Array<{ annotationUID?: string; metadata?: { toolName?: string; referencedImageId?: string } }>)
          .filter((a) => a.annotationUID !== uid && a.metadata?.toolName === POINT_ROI_TOOL_NAME && !!a.metadata.referencedImageId && mine.has(a.metadata.referencedImageId))
          .map((a) => getRoiMaskMeta(a.annotationUID ?? "")?.label);
        setRoiMaskMeta(uid, { label: nextPointName(labels) });
      }
      // 設定の既定名: 作った直後の面・線の ROI（計測・点は対象外。点は P1, P2…）で、名前が空のときだけ付ける。既存の ROI は変えない。
      if (firstCompletion && !getRoiMaskMeta(uid)?.label?.trim()) {
        const dn = getRoiDefaultName();
        const k = annotationRoiKind(ann);
        if (dn && (k === "area" || k === "line")) setRoiMaskMeta(uid, { label: dn });
      }
      // 描き終えた ROI を選択する（選択中の ROI は内側のドラッグで移動できる＝作る→動かすが続けて行える）。
      try {
        csAnnotation.selection.setAnnotationSelected(uid, true, false);
        csToolsUtilities.triggerAnnotationRenderForViewportIds([viewportIdRef.current]);
      } catch {
        /* 選択できなくても描いた ROI は残る */
      }
    };
    eventTarget.addEventListener(csToolsEnums.Events.ANNOTATION_COMPLETED, onAnnotationDone as EventListener);

    // カメラ暴走の自己修復。共有 RenderingEngine 上でスライス/シリーズ切替時にまれに
    // parallelScale が画像フィット規模を大きく超え（真っ黒/点表示）ることがあるため、
    // 検知したら resetCamera + 再描画で復帰する。無限ループ防止に再入ガードと回数上限。
    let healing = false;
    let healAttempts = 0;
    const sanitizeCamera = (vp: Types.IStackViewport): void => {
      if (healing) return;
      const ps = (vp.getCamera() as { parallelScale?: number })?.parallelScale;
      if (!hasFiniteScale(vp)) {
        // NaN・0 以下は、描画面に寸法があるときだけ Fit で復帰する（寸法 0 の間は resetCamera が NaN を作る）。
        if (healAttempts >= 3 || !hasDrawableSize(vp as unknown as { sWidth?: number; sHeight?: number })) return;
        healAttempts++;
        healing = true;
        try { vp.resetCamera(); vp.render(); } catch { /* ignore */ } finally { healing = false; }
        return;
      }
      if (!ps) return;
      const inf = infoRef.current;
      const hWorld = (inf?.rows ?? 512) * (inf?.rowPixelSpacing ?? inf?.pixelAspect ?? 1);
      const wWorld = (inf?.columns ?? 512) * (inf?.columnPixelSpacing ?? 1);
      const fitGuess = Math.max(hWorld, wWorld) / 2; // 概略フィット規模
      if (fitGuess > 0 && ps > fitGuess * 50) {
        if (healAttempts >= 3) return; // これ以上は無限ループ回避のため諦める
        healAttempts++;
        healing = true;
        try { vp.resetCamera(); vp.render(); } catch { /* ignore */ } finally { healing = false; }
      } else {
        healAttempts = 0; // 正常値を観測したらリセット
      }
    };

    const onCameraModified = () => {
      const vp = viewportRef.current;
      if (!vp || disposed) return;
      sanitizeCamera(vp);
      // 値が変わったときだけ入れる（同値なら React は再レンダしない）。
      const nextTr = readTransform(vp);
      applyTransformState(nextTr);
      // スタック再構築をまたいで再適用するため、現在の表示状態を退避する。
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const range = (vp.getProperties() as any)?.voiRange ?? null;
        const presNow = vp.getViewPresentation();
        // NaN の表示状態は保存しない（保存すると再構築・リサイズのたびに再適用されて直らない）。
        if (!isFinitePresentation(presNow)) throw new Error("non-finite presentation");
        lastViewRef.current = {
          pres: presNow,
          voi: range,
          source: getWindowSource(vp.element),
          tone: toneRef.current?.tone,
          rows: infoRef.current?.rows,
          cols: infoRef.current?.columns,
          modality: infoRef.current?.modality,
          presentationKey: presentationKeyRef.current,
          defaultWindow: {
            center: infoRef.current?.windowCenter,
            width: infoRef.current?.windowWidth,
          },
        };
      } catch { /* ignore */ }
      // 向きマーカーは IOP があるときだけ。canvasToWorld 経由で zoom/pan/flip/rotation に追従。
      const nextMk = infoRef.current?.hasOrientation ? computeOrientationMarkers(vp, element) : null;
      applyMarkersState(nextMk);
      // スケールバー（Caliper）: 校正の有無で mm/cm・px と色(黄/グレー)を切替。FOV(ズーム)に追従。
      const calibrated = Boolean(infoRef.current?.columnPixelSpacing);
      const nextSb = computeScaleBar(vp, element, calibrated);
      applyScaleBarState(nextSb);
      // ROI 統計の #n バッジは canvas 座標なので、zoom/pan/flip/rotation に追従させる。
      recomputeRoiStatRowsRef.current();
      // Fusion / プラグイン（H4a）のオーバーレイ位置追従。
      if (renderOverlayRef.current || pluginOverlayRef.current) {
        const next = computeImageRect(vp);
        applyImageRectState(next);
      }
      // リファレンスライン: 自分の面変化を他へ通知し、自分の描画も更新（pan/zoom/回転で追従）。
      if (!compact && !syncGroupId) {
        bumpReference();
        recomputeRefLinesRef.current();
        recomputeCrossRef.current();
        recomputeSpheresRef.current(); // 球プレビューも zoom/pan/回転に追従
      }
      if (!compact) scheduleCapture(); // Undo/Redo 履歴（操作確定後にデバウンス）
    };

    const onStackNewImage = (e: Event) => {
      // この時点の getCurrentImageId() はまだ前の画像。
      const shownId = (e as CustomEvent<{ imageId?: string }>).detail?.imageId;
      loadedId = shownId;
      if (!disposed) followWindow(shownId);
      prepareScalarsForRender(scalarsOf(viewportRef.current));
      publishDicomWindows(followedWindowOf(shownId) ? shownId : undefined);
      // 画像を替えると描画部品が階調関数を画像の値へ戻すので、当て直す。
      if (toneReadyRef.current && !disposed) toneOf().apply();
    };

    // 表示中の画像の DICOM の窓を、画面のメニューへ知らせる。
    const publishDicomWindows = (shownId?: string) => {
      if (disposed || !commandKey || compact || syncGroupId) return;
      const id = shownId ?? (viewportRef.current as Types.IStackViewport | null)?.getCurrentImageId?.() ?? imageIdsRef.current[indexRef.current];
      if (!id) return;
      publishTileWindows(commandKey, { windows: dicomWindowsOf(metaData.get("voiLutModule", id)), scale: suvForImageId(id)?.scale ?? 1 });
    };

    // 表の表示中に窓を変えたら線形にする。
    const onToneVoi = () => {
      if (toneReadyRef.current && !disposed) toneOf().onVoiModified();
    };

    // 色の LUT を着脱すると色関数が入れ替わる。
    const onToneColormap = () => {
      if (toneReadyRef.current && !disposed) toneOf().apply();
    };

    // VOI(WW/WL) を読み戻す。voiRange は [lower, upper]（モダリティ値）。WW=upper−lower, WL=中点。
    const onVoiModified = () => {
      const vp = viewportRef.current;
      if (!vp || disposed) return;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const range = (vp.getProperties() as any)?.voiRange;
      if (range && Number.isFinite(range.lower) && Number.isFinite(range.upper)) {
        showVoi(range);
      }
      scheduleCapture();
    };

    // 窓が潰れて色関数が壊れたら作り直す。画像の切り替えや W/L の変更で、どの画像でも起こりうる。
    const onRepairVoi = () => {
      const vp = viewportRef.current;
      if (!vp || disposed) return;
      // DSA の差分は、幅 1 未満の窓で cornerstone が作る反転した色関数で「血管が暗い」表示になっている
      // （書き出しもこの画面に合わせている）。作り直すと白黒が入れ替わるので触らない。
      const shown = (vp as Types.IStackViewport).getCurrentImageId?.();
      if (shown && dsaNativeImageId(shown)) return;
      try {
        if (repairColorFunction(vp as unknown as RepairableViewport)) vp.render();
      } catch { /* 破棄の途中は無視 */ }
    };

    // setStack の後の共通処理（作り直し・差し替えの両方で使う）。
    const applyLoadedStack = (viewport: Types.IStackViewport, isDead: () => boolean) => {
        // 窓を当てる前に直す（潰れたまま範囲を変えると、色関数の位置が壊れる）。
        onRepairVoi();
        // 輝度/ボクセル/FOV のキャリブレーション情報（読み込み後にメタが揃う）。
        const curId = imageIdsRef.current[indexRef.current];
        const inf = readImageInfo(curId);
        infoRef.current = inf;
        if (!isDead()) setInfo(inf);

        // 初期 Window: DICOM の WindowCenter/Width があれば明示適用する。
        // CT 等は自動 VOI が生 16bit のパディング画素（例 -2048）や広いダイナミックレンジに
        // 引っ張られて真っ黒になりやすいため、DICOM 既定ウィンドウを優先する
        // （voiRange は Modality LUT 適用後＝CT は HU 空間。WindowCenter/Width も同空間）。
        const el = viewport.element;
        const ids = [...imageIdsRef.current];
        const isStale = (): boolean => isDead() || viewportRef.current !== viewport;
        const currentRange = (): VoiRange | null => {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const r = (viewport.getProperties() as any)?.voiRange;
          return r && Number.isFinite(r.lower) && Number.isFinite(r.upper) ? { lower: r.lower, upper: r.upper } : null;
        };
        const sameRange = (a: VoiRange | null, b: VoiRange): boolean =>
          !!a && Math.abs(a.lower - b.lower) <= 1e-9 && Math.abs(a.upper - b.upper) <= 1e-9;
        /** 読み込みの後から決まる窓を当てる（「既定に戻す」の行き先もこれになる）。 */
        const applyLate = (linear: VoiRange, source: WindowSourceState, recreate?: (r: VoiRange) => void): void => {
          try {
            // 値から求めた範囲は線形の約束なので、SIGMOID なら直す。
            const range = convertRange(linear, "linear", toneOf().tone);
            defaultWindowRef.current = { range, source };
            setWindowSource(el, source);
            if (recreate) recreate(range);
            else viewport.setProperties({ voiRange: { lower: range.lower, upper: range.upper } });
            viewport.render();
            showVoi(range);
          } catch {
            /* 破棄の途中は無視 */
          }
        };
        defaultWindowRef.current = null;
        let needsFallback = false;
        let lateFallback: (() => void) | null = null;
        if (inf.windowCenter !== undefined && inf.windowWidth !== undefined && inf.windowWidth > 0) {
          const header = rangeFromWindow(inf.windowCenter, inf.windowWidth, voiFunctionOfViewport(viewport));
          setWindowSource(el, { origin: "header" });
          viewport.setProperties({ voiRange: header });
          // DICOM の窓が値とまったく交わらない（画面が 1 色になる）ときは、値から求めた窓に替える。initialWindow.ts
          if (!isColorImage(inf)) {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const lut: any = metaData.get("modalityLutModule", curId) ?? {};
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const pixel: any = metaData.get("imagePixelModule", curId) ?? {};
            // 表を当てた画像は出力の値域が格納値のビット数で決まらないので、潰れの判定をしない。
            const collapsed = !inf.modalityLut?.applied && rescaleCollapses(Number(lut.rescaleSlope ?? 1), Number(pixel.bitsStored), inf.windowWidth);
            const open = readModalitySliceSync(curId, { suv: false });
            const openRange = open ? dataRangeWithoutPadding(open.values, paddingRangeOf(curId, { suv: false })) : null;
            needsFallback = !headerWindowUsable(header, openRange, collapsed);
            if (needsFallback) {
              const dicom = { center: inf.windowCenter, width: inf.windowWidth };
              lateFallback = () => {
                void resolveHeaderFallback({ header, collapsed, imageIds: ids, read: readModalityValues, isStale }).then((r) => {
                  if (!r || isStale()) return;
                  const source: WindowSourceState = { origin: "computed", reason: r.reason, dicom, data: r.data };
                  // 待っている間に窓が変わっていたら（利用者の操作など）上書きしない。既定の行き先だけ覚える。
                  if (getWindowSource(el)?.origin === "header" && sameRange(currentRange(), header)) applyLate(r.range, source);
                  else defaultWindowRef.current = { range: r.range, source };
                });
              };
            }
          }
        } else {
          setWindowSource(el, { origin: "computed" });
          if (!suvForImageId(curId)) {
            // WL も SUV 校正も無く、開いたスライスの値が全部同じ（先頭が全画素 0 の PET など）だと、cornerstone の既定の窓が
            // 幅 0 になり、vtk の色関数が壊れて画像が白（反転で黒・赤）になる。幅のある最小の窓を置き、
            // シリーズの数枚の値が取れ次第、そこから決めた窓に置き換える（値に幅があるスライスでは何もしない）。flatSliceWindow.ts
            const slice = readModalitySliceSync(curId);
            const padding = slice && !isColorImage(inf) ? paddingRangeOf(curId) : null;
            const guard = flatSliceGuardRange(slice?.values);
            if (guard) {
              // setStack の時点で、cornerstone は幅 0 の窓で色関数を作ってしまっている。範囲を変えても（setRange）NaN になるだけなので、
              // 色関数を作り直させる（forceRecreateLUTFunction）。
              const setRangeRecreating = (r: VoiRange): void => {
                viewport.setProperties({ voiRange: { lower: r.lower, upper: r.upper } });
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                (viewport as any).setVOI?.({ lower: r.lower, upper: r.upper }, { forceRecreateLUTFunction: true, voiUpdatedWithSetProperties: true });
              };
              setRangeRecreating(guard);
              lateFallback = () => {
                void refineFlatSliceWindow(guard, {
                  imageIds: ids,
                  seriesRange: (list, stale) => seriesSpreadRange(list, readModalityValuesCalibrated, stale),
                  currentRange,
                  isStale,
                  apply: (r) => applyLate(r, { origin: "computed" }, setRangeRecreating),
                });
              };
            } else if (slice && padding) {
              // 余白を宣言する画像は、余白を除いた分布から決める（cornerstone の既定は余白を含む最小〜最大）。
              const w = autoWindowFromScalars(slice.values, undefined, padding);
              if (w) viewport.setProperties({ voiRange: { lower: w.center - w.width / 2, upper: w.center + w.width / 2 } });
              else {
                lateFallback = () => {
                  const before = currentRange();
                  void seriesSpreadRange(ids, readModalityValuesCalibrated, isStale).then((r) => {
                    if (r && !isStale() && before && sameRange(currentRange(), before)) applyLate(r, { origin: "computed" });
                  });
                };
              }
            }
          }
        }
        const loadedRange = currentRange();
        const loadedSource = getWindowSource(el);
        if (loadedRange && loadedSource) defaultWindowRef.current = { range: loadedRange, source: loadedSource };
        // 現在フレームの imageData で確実にフィットさせる（parallelScale と focalPoint を再計算）。
        // マルチフレーム/MOSAIC（例: fMRI の frames/N）では setStack 内部のカメラ設定が
        // 現フレームの実幾何（64×64・origin）と異なる幾何でフィットし、parallelScale が過大（画像が
        // 極小）・focalPoint がズレ（隅寄り）になることがある。しかも誤差が ResizeObserver の暴走ガード
        // （50倍）未満だと setViewPresentation 再適用で保持され、リサイズしても直らない。ここで現フレーム
        // へ明示的に resetCamera し、正しいフィットを土台にする（通常画像は setStack と同一フィットで無害）。
        try {
          // 寸法 0（レイアウト途中）で resetCamera すると parallelScale が NaN になる。寸法が出たときの ResizeObserver で Fit する。
          if (hasDrawableSize(viewport as unknown as { sWidth?: number; sHeight?: number })) viewport.resetCamera();
        } catch { /* ignore */ }

        // スタック再構築（C/T・ThickSlab 切替）前の表示状態を、同一シリーズ幾何なら再適用する。
        // これにより「デフォルトでない表示状態のまま ThickSlab を ON にしても、その状態で表示」される。
        // 上の resetCamera（正しいフィット）を土台に相対ズーム/パン/回転/flip を重ねる（ResizeObserver と同順序）。
        const prevView = lastViewRef.current;
        let carriedTone: Tone | undefined;
        if (
          prevView &&
          prevView.rows === inf.rows &&
          prevView.cols === inf.columns &&
          prevView.modality === inf.modality
        ) {
          // 向きが変わったら（presentationKey が違う）、行列数が偶然同じでも別の面なので zoom/pan/回転/反転は引き継がない。
          if (prevView.presentationKey === presentationKeyRef.current && isFinitePresentation(prevView.pres)) {
            try { viewport.setViewPresentation(prevView.pres); } catch { /* ignore */ }
          }
          // 🚨 **VOI は「値空間が同じとき」だけ引き継ぐ**。
          // ThickSlab（近傍スライスの平均）は値空間が変わらないので引き継いでよいが、
          // DSA（差分）は 0..255 の生画素から対数差分 ±0.7 へ**値空間そのものが変わる**。
          // 引き継ぐと元画像の W/L（例 127.5/255）が差分に当たり、**画面が真っ白に飽和する**
          // （実機で発生。「真っ黒でない」チェックは通ってしまい、目視で気づいた）。
          // 値と重ならない DICOM の窓を持つスタックへは、自動の窓を持ち越さない（下で値から決め直す）。
          if (
            prevView.voi &&
            sameValueSpace(prevView.defaultWindow, inf) &&
            !(needsFallback && isAutomaticOrigin(prevView.source?.origin ?? "header"))
          ) {
            try {
              if (prevView.source) setWindowSource(el, prevView.source);
              viewport.setProperties({ voiRange: prevView.voi });
              carriedTone = prevView.tone;
            } catch { /* ignore */ }
          }
        }
        toneOf().adopt(carriedTone ?? (voiFunctionOfViewport(viewport) === "SIGMOID" ? "sigmoid" : "linear"));
        toneReadyRef.current = true;
        toneOf().apply();
        setToneState(toneOf().state());
        viewport.render();
        // 引き継いだ窓が前のフレームの DICOM の窓なら、表示中のフレームの窓にする。
        followWindow(viewport.getCurrentImageId?.());
        setWlSource(getWindowSource(el));
        lateFallback?.();
        const presented = pendingPresentationRef.current;
        pendingPresentationRef.current = null;
        if (presented) applyDisplayRef.current?.(presented);
        publishDicomWindows();
        applyPetDefaultLut(inf.modality, isDead);

        // スライス方向ボクセル奥行きは非同期（複数枚は隣接スライスのメタを要する）。後から合流。
        void (async () => {
          const r = await computeSliceSpacing(curId, imageIdsRef.current, inf.sliceThickness);
          if (isDead()) return;
          const merged = { ...inf, sliceSpacing: r.spacing, sliceSpacingSource: r.source };
          infoRef.current = merged;
          setInfo(merged);
        })();
    };

    const onWindowSource = () => {
      if (!disposed) setWlSource(getWindowSource(viewportRef.current?.element));
    };

    // 階調の選択は、別のシリーズへ持ち越さない。読み込みが終わるまでは当て直さない。
    toneReadyRef.current = false;
    const toneSeries = seriesUidOf(imageIdsRef.current[0] ?? "");
    if (toneSeries && toneSeries !== toneSeriesRef.current) {
      toneSeriesRef.current = toneSeries;
      pendingPresentationRef.current = null;
      if (toneRef.current) {
        toneRef.current.present(null); // 読み込み前なので画面には当たらず、指定だけを捨てる
        toneRef.current.adopt("linear");
      }
      setToneState(null);
    }
    const live: LiveSetup = { teardown: () => {}, ready: false, pending: false };
    const prevLive = liveSetupRef.current;
    if (prevLive?.pending) {
      prevLive.pending = false; // 前回の後始末を取り消す（引き取るか、ここで即座に片付けるか）
      const viewport = viewportRef.current;
      if (prevLive.ready && viewport && imageIdsRef.current.length > 0) {
        // 差し替え: viewport・ツールグループ・同期・リスナー・ResizeObserver は前回のものを引き継ぐ。
        let cancelled = false;
        swapPendingRef.current++;
        swapChainRef.current = swapChainRef.current.then(async () => {
          let showTimer: number | undefined;
          try {
            if (cancelled) return; // 後続の差し替えに追い越された
            // 未取得の画像への切替は取得を待つ。120ms 以上かかるときだけスピナーを出す（スライス送りと同じ）。
            showTimer = window.setTimeout(() => {
              if (!cancelled) applySliceLoading(true);
            }, 120);
            setError(null);
            // 作り直していた頃と同じく、スタックが変わったらこのビューポートのセグメンテーションは外す。
            if (!compact && !syncGroupId) disposeViewportSegmentation(viewportId);
            await viewport.setStack(imageIdsRef.current, indexRef.current);
            if (cancelled) return;
            applyLoadedStack(viewport, () => cancelled);
            if (!compact && !syncGroupId) {
              await preparePhaseMasks(imageIdsRef.current);
              if (cancelled) return;
              reattachStackSegmentations(viewportId, imageIdsRef.current);
              // 塗りツールを選んだままの差し替え（シリーズ内の C/T 切替など）は、新しいスタックへ準備し直す。
              const tool = activeToolRef.current;
              if (SEG_EDIT_TOOLS.has(tool) && !annotationBlockKind()) setActiveToolRef.current?.(tool);
            }
            // 差し替え中に z が動いていたら追いつく（スライス送り effect は差し替え中は手を出さない）。
            if (viewport.getCurrentImageIdIndex() !== indexRef.current) {
              await viewport.setImageIdIndex(indexRef.current);
            }
            if (!compact && !syncGroupId) onVoiModified();
          } catch (e) {
            if (!cancelled) setError(String(e));
          } finally {
            if (showTimer !== undefined) window.clearTimeout(showTimer);
            applySliceLoading(false);
            swapPendingRef.current--;
          }
        });
        liveSetupRef.current = prevLive;
        return () => {
          cancelled = true;
          deferTeardown(prevLive, liveSetupRef);
        };
      }
      prevLive.teardown();
    }
    liveSetupRef.current = live;

    (async () => {
      try {
        setLoading(true);
        setError(null);
        // 🚨 **空のスタックは「失敗」ではない。まだ来ていないだけ。**
        //    XA（マルチフレーム）は backend の展開とプリウォームが終わるまでフレームを
        //    渡さない設計なので（`SeriesViewer` の `xaReady`）、開いた直後は**必ず**
        //    空で 1 回描画される。そのまま `setStack([])` まで進むと Cornerstone が投げ、
        //    「取得に失敗しました」が一瞬出てから画像が出る——**毎回出る**ので、
        //    利用者には「毎回失敗している」と読める（実機で指摘された）。
        //    ここでは読み込み中のまま待つ。フレームが来れば `stackKey` が変わって再実行される。
        if (imageIdsRef.current.length === 0) return;
        await ensureCornerstoneInitialized();
        if (disposed) return;

        const engine = getEngine();
        engine.enableElement({ viewportId, type: Enums.ViewportType.STACK, element });
        const viewport = engine.getViewport(viewportId) as Types.IStackViewport;
        viewportRef.current = viewport;
        // 1 枚目の描画の前から付ける（1 枚目が値なしだけだと、その値域で描画の状態が壊れる。viewer/scalarRange.ts）。
        element.addEventListener(EVENTS.STACK_NEW_IMAGE, onStackNewImage);
        element.addEventListener(EVENTS.VOI_MODIFIED, onToneVoi);
        element.addEventListener(EVENTS.COLORMAP_MODIFIED, onToneColormap);
        element.addEventListener(EVENTS.VOI_MODIFIED, onRepairVoi);
        element.addEventListener(WINDOW_SOURCE_EVENT, onWindowSource);
        await viewport.setStack(imageIdsRef.current, indexRef.current);
        if (disposed) return;
        applyLoadedStack(viewport, () => disposed);

        // CAMERA_MODIFIED は compact でも必要（向きマーカー/スケールバーの初期計算・再Fit）。
        element.addEventListener(EVENTS.CAMERA_MODIFIED, onCameraModified);
        // フォーカス中タイルを記録（ROI マネージャの「＋新規マスク」対象）。base ビューポートのみ。
        if (!compact) element.addEventListener("pointerdown", onFocusPointerDown);
        // Ctrl/⌘＋クリックで ROI の選択を足す・外す、押した瞬間の選択を控える（viewer/roiInteriorGrab.ts）。
        const offSelection = installSelectionGestures(element);
        const offRange = installRangeSelect(element, {
          isActive: () => activeToolRef.current === ROI_RANGE_TOOL_NAME,
          onSelected: (n) => emitToast(t("roi.range.selected", { n })),
        });
        removeSelectionGestures = () => { offRange(); offSelection(); };

        const wireTools = (tg: ReturnType<typeof ToolGroupManager.createToolGroup>) => {
          if (!tg) return;
          // 左ドラッグ=WW/WL、中・右ドラッグ=設定のツール（既定は Pan・Zoom）。ホイールはスライス送り。
          if (!tg.hasTool(WindowLevelTool.toolName)) {
            tg.addTool(WindowLevelTool.toolName);
            tg.addTool(PanTool.toolName);
            tg.addTool(ZoomTool.toolName);
            // 拡大レンズ。倍率は 4 倍（viewer/magnifier.ts。magnifySize は倍率ではない）。
            tg.addTool(MagnifyTool.toolName);
            installTrueMagnification(tg.getToolInstance(MagnifyTool.toolName));
            tg.setToolPassive(MagnifyTool.toolName);
            // 計測（ROI）ツールは passive で追加。setActiveTool で左ドラッグに割当。
            for (const tn of MEASURE_TOOLS) {
              // 設定は登録時にしか渡せない（2 度目の addTool は無視される）。
              // 統計の表示（getTextLines）もここで全ツール共通の実装に差し替える
              // ——ツール既定に任せると矩形だけ詳しく・ポリゴンは面積だけ、に戻る。
              tg.addTool(tn, measureToolConfig(tn));
              tg.setToolPassive(tn);
            }
            // テキスト注釈。文字は本体の入力欄で受ける（Electron は prompt() が無い）。Label は編集の経路を足す。
            for (const tn of TEXT_TOOLS) {
              tg.addTool(tn, textAnnotationConfig());
              tg.setToolPassive(tn);
            }
            installLabelEdit(tg.getToolInstance(LabelTool.toolName));
            installArrowOnly(tg.getToolInstance(ArrowAnnotateTool.toolName));
            installArrowName(tg.getToolInstance(ArrowAnnotateTool.toolName));
            // ImageJ インポートの polygon/freehand ROI 描画用（メニューには出さず passive で追加）。
            tg.addTool(PlanarFreehandROITool.toolName, measureToolConfig(PlanarFreehandROITool.toolName));
            tg.setToolPassive(PlanarFreehandROITool.toolName);
            // 輪郭の押し整え（上流 SculptorTool）。MEASURE_TOOLS には入れない（統計の差し替え・内側移動を掛けない）。
            tg.addTool(SculptorTool.toolName, sculptorToolConfig());
            guardSculptor(tg.getToolInstance(SculptorTool.toolName) as never, {
              getAnnotation: (uid) => (csAnnotation.state as unknown as { getAnnotation(u: string): { invalidated?: boolean } | undefined }).getAnnotation(uid),
              notifyModified: (ann, el) =>
                (csAnnotation.state as unknown as { triggerAnnotationModified?: (a: unknown, e?: HTMLDivElement, c?: unknown) => void }).triggerAnnotationModified?.(ann, el, csToolsEnums.ChangeTypes.HandlesUpdated),
            });
            tg.setToolPassive(SculptorTool.toolName);
            // 選択中の閉じた ROI は内側のドラッグで移動、選択中の ROI はまとめて移動（viewer/roiInteriorGrab.ts）。
            // 判定はツールグループ単位（GridView リンクでは複数タイルで共有）なので、このグループの左ドラッグを見る。
            // 範囲選択ツールでも、選択中の ROI は内側を掴んでまとめて動かせる。
            const measureActive = () => {
              const primary = tg.getActivePrimaryMouseButtonTool();
              return primary === ROI_RANGE_TOOL_NAME || MEASURE_TOOLS.includes(primary);
            };
            for (const tn of [...MEASURE_TOOLS, ...TEXT_TOOLS, PlanarFreehandROITool.toolName]) {
              installInteriorGrab(tg.getToolInstance(tn), {
                isMeasureToolActive: measureActive,
                isRangeToolActive: () => tg.getActivePrimaryMouseButtonTool() === ROI_RANGE_TOOL_NAME,
                onCrossPatientSelection: () => emitToast(t("roi.move.crossPatient")),
                onGroupMoved: (anns) => {
                  const owners = new Set(anns.map((a) => getRoiMaskMeta(a.annotationUID)?.patientKey || roiContextRef.current?.patientKey));
                  for (const pk of owners) if (pk) scheduleRoiSave(pk);
                },
                onSkipped: (n) => emitToast(t("roi.move.skipped", { n })),
              });
            }
            // ROI ブラシ（セグメンテーション編集）。passive で追加。
            tg.addTool(BrushTool.toolName);
            tg.setToolPassive(BrushTool.toolName);
            // ○（編集対象）が別のタイルにあるタイルでは、ブラシの円を出さない（出ると塗れるように見える）。
            const brush = tg.getToolInstance(BrushTool.toolName) as unknown as { updateCursor?: (evt: { detail: { element: HTMLDivElement } }) => void; disableCursor?: () => void };
            const updateCursor = brush.updateCursor?.bind(brush);
            brush.updateCursor = (evt) => {
              const vpId = getEnabledElement(evt.detail.element)?.viewport?.id;
              if (vpId && !isEditTargetOnViewport(vpId)) {
                brush.disableCursor?.();
                csToolsUtilities.triggerAnnotationRenderForViewportIds([vpId]);
                return;
              }
              updateCursor?.(evt);
            };
            // 3D Wand（ワンクリック growCut 領域成長）。passive で追加、setActiveTool で Primary 割当。
            // Wand（対話型リージョングロー: 2D/3D）。passive で追加、setActiveTool で mode 設定＋Primary 割当。
            tg.addTool(WandTool.toolName);
            tg.setToolPassive(WandTool.toolName);
            // Level Sets（対話型・Fast Marching、L1 時点）。passive で追加、setActiveTool で Primary 割当。
            tg.addTool(LevelSetTool.toolName);
            tg.setToolPassive(LevelSetTool.toolName);
            // 3D ポイント（指した点を全 2D タイルへ示す）。passive で追加、setActiveTool で Primary 割当。
            tg.addTool(CrossPointTool.toolName);
            tg.setToolPassive(CrossPointTool.toolName);
            tg.addTool(RoiRangeTool.toolName);
            tg.setToolPassive(RoiRangeTool.toolName);
            // Scissors（矩形・円・球）。3 種とも passive で追加、setActiveTool で形に応じた 1 つを Primary 割当。
            for (const tn of SCISSORS_TOOL_NAMES) {
              tg.addTool(tn);
              tg.setToolPassive(tn);
            }
            // ブラシ・消しゴム・はさみに、ロックと編集の規則を通す。
            tg.setToolConfiguration(BrushTool.toolName, { strategies: brushStrategies(), brushSize: getBrushDiameter() / 2 });
            (["rect", "circle", "sphere"] as const).forEach((shape) => {
              tg.setToolConfiguration(scissorsToolName(shape), { strategies: scissorStrategies(shape) });
            });
            // 左=W/L、中・右は設定のツール（既定は中=Pan・右=Zoom）。2 本指タッチでピンチ Zoom ＋ Pan（§3.3）。
            applyMouseBindings(tg, PRIMARY_TOOLS, WindowLevelTool.toolName, getMouseBindings(), { touchZoom: true });
          }
          tg.addViewport(viewportId, ENGINE_ID);
        };

        if (syncGroupId) {
          // GridView リンク: 共有ツールグループ＋camera/VOI 同期（シリーズ全体で連動）。
          wireTools(ToolGroupManager.getToolGroup(syncGroupId) ?? ToolGroupManager.createToolGroup(syncGroupId));
          getOrCreateCameraSync(`${syncGroupId}:cam`).add({ renderingEngineId: ENGINE_ID, viewportId });
          getOrCreateVoiSync(`${syncGroupId}:voi`).add({ renderingEngineId: ENGINE_ID, viewportId });
          getOrCreateVoiOriginSync(`${syncGroupId}:voiSource`).add({ renderingEngineId: ENGINE_ID, viewportId });
        } else if (!compact) {
          // 単独ツールグループ（SliderView）。
          wireTools(ToolGroupManager.getToolGroup(toolGroupId) ?? ToolGroupManager.createToolGroup(toolGroupId));
          // 作り直したツールグループへ、選んでいたツールを戻す（上の setActiveToolRef 参照）。
          const remembered = activeToolRef.current;
          if (remembered && remembered !== WindowLevelTool.toolName && !annotationBlockKind()) {
            queueMicrotask(() => setActiveToolRef.current?.(remembered));
          }
          element.addEventListener(EVENTS.VOI_MODIFIED, onVoiModified);
          element.addEventListener("mousemove", onMove);
          element.addEventListener(EVENTS.PRE_STACK_NEW_IMAGE, onPreStackNewImage);
          element.addEventListener(EVENTS.IMAGE_RENDERED, onImageRendered);
          unsubscribeProbe = subscribeFusionProbeData((key) => {
            if (key === viewportId || key.startsWith(`${viewportId}::`)) resample();
          });
          element.addEventListener("mouseleave", onLeave);
          element.addEventListener("mousedown", onEditGate, true);
          onVoiModified();
        }
        onCameraModified();

        // コンポーネント拡縮に追従。再 Fit したうえで相対 zoom/pan/rotation/flip を維持する。
        // 注意: 共有 RenderingEngine では engine.resize(true,false) の自動再フィットが
        // 複数ビューポート時に誤った巨大 parallelScale を返し（黒画面/スケールバー暴走）、
        // さらに get/setViewPresentation で増幅される。これを避けるため、canvas のリサイズは
        // keepCamera=true（自動フィットしない）にし、フィットは viewport 単位の resetCamera で行う。
        // 実サイズが変化したときのみ実行（resize フィードバックループも防止）。
        // 実処理は scheduleEngineResize（エンジン単位で 1 回に束ね、退避→resize→再Fit→再適用）。
        // ★初回フィット補正: seed を 0 にして、ResizeObserver が observe() 時に必ず配送する
        // 「初回通知」で必ず補正フィットを走らせる。enableElement 時にコンテナが未確定サイズ
        // （flex レイアウト途中等）だと canvas が誤アスペクトで作られ画像が縦長等に歪むため、
        // レイアウト確定後の初回通知で canvas を実サイズへ同期＋再フィットして直す。
        // （observe は container を監視。engine.resize は canvas を変えるだけでループしない。）
        let lastRW = 0;
        let lastRH = 0;
        resizeObserver = new ResizeObserver(() => {
          const vp = viewportRef.current;
          if (!vp || disposed) return;
          const w = element.clientWidth;
          const h = element.clientHeight;
          if (!w || !h) return; // 退化サイズ（レイアウト途中）は無視
          if (w === lastRW && h === lastRH) return; // 実サイズ変化なし
          lastRW = w;
          lastRH = h;
          // ★ここで直接 engine.resize しない。タイルごとに呼ぶと 2 番目以降のタイルが
          // 「再基準化済みの zoom」を読んでしまい表示倍率がずれるため、エンジン単位で束ねる。
          scheduleEngineResize(engine);
        });
        resizeObserver.observe(element);

        live.ready = true; // ここまで揃ったら、次の C/T 切替は差し替えで済ませてよい
        if (!disposed) setLoading(false);
      } catch (e) {
        if (!disposed) {
          setError(String(e));
          setLoading(false);
        }
      }
    })();

    live.teardown = () => {
      disposed = true;
      resizeObserver?.disconnect();
      element.removeEventListener(EVENTS.CAMERA_MODIFIED, onCameraModified);
      element.removeEventListener(EVENTS.STACK_NEW_IMAGE, onStackNewImage);
      element.removeEventListener(EVENTS.VOI_MODIFIED, onToneVoi);
      element.removeEventListener(EVENTS.COLORMAP_MODIFIED, onToneColormap);
      element.removeEventListener("pointerdown", onFocusPointerDown);
      removeSelectionGestures?.();
      // 描画中のまま壊すと全体の描画中フラグが残り、以後どこにも描けなくなる
      cancelContourDrawing(ToolGroupManager.getToolGroup(syncGroupId ?? toolGroupId), viewportId, element);
      element.removeEventListener(EVENTS.VOI_MODIFIED, onVoiModified);
      element.removeEventListener(EVENTS.VOI_MODIFIED, onRepairVoi);
      element.removeEventListener(WINDOW_SOURCE_EVENT, onWindowSource);
      element.removeEventListener("mousemove", onMove);
      element.removeEventListener(EVENTS.PRE_STACK_NEW_IMAGE, onPreStackNewImage);
      element.removeEventListener(EVENTS.IMAGE_RENDERED, onImageRendered);
      unsubscribeProbe?.();
      element.removeEventListener("mouseleave", onLeave);
      element.removeEventListener("mousedown", onEditGate, true);
      eventTarget.removeEventListener(csToolsEnums.Events.ANNOTATION_COMPLETED, onAnnotationDone as EventListener);
      if (!compact && !syncGroupId) {
        disposeViewportSegmentation(viewportId);
      }
      if (syncGroupId) {
        // 共有ツールグループ/同期からこのビューポートだけ外す（グループ自体は他セルが使用）。
        try {
          getOrCreateCameraSync(`${syncGroupId}:cam`).remove({ renderingEngineId: ENGINE_ID, viewportId });
        } catch {
          /* 無ければ無視 */
        }
        try {
          getOrCreateVoiSync(`${syncGroupId}:voi`).remove({ renderingEngineId: ENGINE_ID, viewportId });
          getOrCreateVoiOriginSync(`${syncGroupId}:voiSource`).remove({ renderingEngineId: ENGINE_ID, viewportId });
        } catch {
          /* 無ければ無視 */
        }
        try {
          ToolGroupManager.getToolGroup(syncGroupId)?.removeViewports(ENGINE_ID, viewportId);
        } catch {
          /* 無ければ無視 */
        }
      } else {
        try {
          ToolGroupManager.destroyToolGroup(toolGroupId);
        } catch {
          /* 無ければ無視 */
        }
      }
      try {
        getEngine().disableElement(viewportId);
      } catch {
        /* 既に破棄済みなら無視 */
      }
      viewportRef.current = null;
    };
    return () => deferTeardown(live, liveSetupRef);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stackKey]);

  // スライス送り: imageIndex の変化を viewport へ反映（同一スタック内は setImageIdIndex が速い）。
  useEffect(() => {
    const v = viewportRef.current;
    if (!v) return;
    // C/T の差し替え中は差し替え側が index を合わせる（setStack と setImageIdIndex を競合させない）。
    if (swapPendingRef.current > 0) return;
    let cancelled = false;
    let showTimer: number | undefined;
    (async () => {
      try {
        if (v.getCurrentImageIdIndex() !== imageIndex) {
          // 未取得スライスへの移動は WADO 取得を伴い得る。120ms 以上かかった場合だけ
          // スピナーを出し、キャッシュ済みスライスの高速切替ではチラつかせない。
          showTimer = window.setTimeout(() => {
            if (!cancelled) applySliceLoading(true);
          }, 120);
          await v.setImageIdIndex(imageIndex);
        }
        if (cancelled) return;
        // スライスごとに Rescale/Window/IPP 等が変わりうるので再読込（奥行きは据え置き）。
        const base = readImageInfo(imageIds[imageIndex]);
        const prev = infoRef.current;
        const merged = { ...base, sliceSpacing: prev?.sliceSpacing, sliceSpacingSource: prev?.sliceSpacingSource };
        infoRef.current = merged;
        setInfo(merged);
        // LUT(colormap) はスライス変更で actor の transfer function が grayscale に戻ることがある
        // （特に未ロード画像の初回表示）。viewport が保持する現在の colormap を読み直して再適用する。
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const cmap = (v.getProperties() as any)?.colormap;
        if (cmap?.name) {
          try { v.setProperties({ colormap: cmap }); v.render(); } catch { /* ignore */ }
        }
        // リファレンスライン: スライスが変わると面も変わるので他へ通知し自分も更新（ZCT 追従）。
        if (!compact && !syncGroupId) {
          bumpReference();
          recomputeRefLinesRef.current();
          recomputeCrossRef.current();
          recomputeSpheresRef.current(); // 球断面円もスライス追従
        }
      } catch {
        // スライス切替の競合・例外時はフォールバックとして再フィット＋再描画を試みる
        // （まれに描画が崩れて真っ黒になるのを復帰させる）。
        try {
          const vp = viewportRef.current;
          if (vp && !cancelled) { vp.resetCamera(); vp.render(); }
        } catch { /* ignore */ }
      } finally {
        if (showTimer !== undefined) window.clearTimeout(showTimer);
        if (!cancelled) applySliceLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      if (showTimer !== undefined) window.clearTimeout(showTimer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [imageIndex, stackKey]);

  // Fusion オーバーレイの着脱を購読。載っている間だけカーソル値を二段（前景／背景）にする。
  // 値そのものはカーソル移動時に読むので、ここは「段を出すかどうか」だけを追う。
  useEffect(() => {
    const viewportId = viewportIdRef.current;
    const refresh = () => {
      const on = hasFusionProbe(viewportId);
      setFusionActive(on);
      if (!on) setFgSample(null);
    };
    refresh();
    return subscribeFusionProbe(refresh);
  }, []);

  // SUV 校正の変更を購読。校正が付与/解除されたら info を読み直し（suvScale/suvUnit が反映され、
  // カーソル値・ROI 統計・W/L 表示が SUV へ切替）、本家同様に SUV 標準ウィンドウを自動適用する。
  const suvScaleRef = useRef<number | undefined>(undefined);
  useEffect(() => {
    const refresh = () => {
      const curId = imageIdsRef.current[indexRef.current];
      if (!curId) return;
      const scale = suvForImageId(curId)?.scale;
      // info を再読込（readImageInfo は suvStore を参照して suvScale/suvUnit を含める）。
      const base = readImageInfo(curId);
      const prev = infoRef.current;
      const merged = { ...base, sliceSpacing: prev?.sliceSpacing, sliceSpacingSource: prev?.sliceSpacingSource };
      infoRef.current = merged;
      setInfo(merged);
      // 校正状態が変化したときだけウィンドウを操作する（手で決めた窓・同期やプラグインの窓は変えない）。
      if (scale !== suvScaleRef.current) {
        if (!isAutomaticOrigin(getWindowSource(viewportRef.current?.element)?.origin ?? "header")) {
          /* 窓はそのまま */
        } else if (scale) applyCalibratedWindow(suvForImageId(curId)!.type, scale, curId);
        else resetWindow();
        suvScaleRef.current = scale;
      }
    };
    // マウント時に既存校正を反映（購読前の初期同期）。
    suvScaleRef.current = suvForImageId(imageIdsRef.current[indexRef.current])?.scale;
    return subscribeSuvStore(refresh);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stackKey]);

  // renderOverlay / プラグインオーバーレイが後から有効化されたとき（Fusion 設定時・
  // プラグイン実行時）に矩形を初期計算する。
  // renderOverlay は親で useCallback 安定化されている前提（毎レンダ別関数だとループするため）。
  useEffect(() => {
    if (!renderOverlay && !pluginOverlay) {
      applyImageRectState(null);
      return;
    }
    const vp = viewportRef.current;
    if (vp) {
      const next = computeImageRect(vp);
      applyImageRectState(next);
    }
  }, [renderOverlay, pluginOverlay]);

  // スタック（シリーズ・C/T）が変わったらプラグインオーバーレイは破棄する。
  // 別シリーズに他シリーズの計算結果が残るのを防ぐ（imageId 一致だけでは C/T 切替を跨げる）。
  useEffect(() => {
    setPluginOverlay(null);
  }, [stackKey]);

  // 値マップ → RGBA。LUT 名が指定されていれば本体の LUT を取ってきて色付けする。
  useEffect(() => {
    const canvas = overlayCanvas;
    if (!canvas || !pluginOverlay) return;
    let alive = true;
    const draw = (lut: LutData | null) => {
      if (!alive) return;
      canvas.width = pluginOverlay.cols;
      canvas.height = pluginOverlay.rows;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      const rgba = rasterizeOverlay(pluginOverlay.data, pluginOverlay.opacity, pluginOverlay.window, lut);
      // createImageData 経由で詰める（new ImageData(rgba, …) は Uint8ClampedArray の
      // ArrayBufferLike と lib.dom の ImageDataArray が噛み合わない）。
      const img = ctx.createImageData(pluginOverlay.cols, pluginOverlay.rows);
      img.data.set(rgba);
      ctx.putImageData(img, 0, 0);
    };
    if (pluginOverlay.colormap) {
      // 取得できなければグレースケールで描く（色が付かないだけで、結果は見える）。
      fetchLutData(pluginOverlay.colormap).then(draw).catch(() => draw(null));
    } else {
      draw(null);
    }
    return () => {
      alive = false;
    };
  }, [pluginOverlay, overlayCanvas]);

  // リファレンスライン: base ビューポートを source として常時登録（他ビューが参照）。
  // ラベル（シリーズ名）変化・再構築で再登録。SliderView base のみ。
  useEffect(() => {
    if (compact || syncGroupId) return;
    const unregister = registerReferenceSource({
      id: viewportIdRef.current,
      label: referenceLabel ?? "",
      getViewport: () => viewportRef.current,
    });
    return unregister;
  }, [compact, syncGroupId, referenceLabel]);

  // リファレンスライン: 他 source の面変化を購読し、自分の描画を更新する。
  useEffect(() => {
    if (compact || syncGroupId) return;
    const unsub = subscribeReference(() => recomputeRefLinesRef.current());
    return unsub;
  }, [compact, syncGroupId]);

  // 3D ポイント: ツールが知っているのはビューポート ID だけなので、タイル ID と結ぶ。点・他タイルの変化を購読して印を更新する。
  useEffect(() => {
    if (compact || syncGroupId || !crossPointTileId) return;
    const unbind = bindCrossPointViewport(viewportIdRef.current, crossPointTileId);
    const unsub = subscribeCrossPoint(() => recomputeCrossRef.current());
    recomputeCrossRef.current();
    return () => {
      unbind();
      unsub();
    };
  }, [compact, syncGroupId, crossPointTileId, loading, stackKey]);

  // リファレンスライン: トグル変化・初期化完了で再計算（自分が target としての描画）。
  useEffect(() => {
    recomputeRefLines();
  }, [referenceLinesEnabled, loading, stackKey, recomputeRefLines]);

  // 3D 球プレビュー: ストア変化を購読し、初期化完了・スライス・スタックで再計算。
  useEffect(() => {
    if (compact || syncGroupId) return;
    return subscribeRoi3d(() => recomputeSpheresRef.current());
  }, [compact, syncGroupId]);
  useEffect(() => {
    recomputeSpheres();
  }, [loading, stackKey, imageIndex, recomputeSpheres]);

  // シリーズ Sync（表示状態）: base ビューポートをグローバル presentation+VOI synchronizer に
  // add/remove する。SliderView base のみ（compact/grid セルは対象外）。viewSyncEnabled と
  // 初期化完了(loading)・スタック再構築(stackKey)に追従する。
  useEffect(() => {
    if (compact || syncGroupId || !viewSyncEnabled || loading) return;
    const vp = viewportRef.current;
    if (!vp) return;
    const target = { renderingEngineId: ENGINE_ID, viewportId: viewportIdRef.current };
    const pres = getOrCreatePresentationSync("graphy-series:pres");
    const voi = getOrCreateSeriesVoiSync("graphy-series:voi");
    try { pres.add(target); } catch { /* 既参加なら無視 */ }
    try { voi.add(target); } catch { /* 既参加なら無視 */ }
    // W/L 相対同期: 参加時点の W/L を基準値として記録（以降は変化量のみ適用）。
    captureVoiBaseline(viewportIdRef.current, vp);
    return () => {
      try { pres.remove(target); } catch { /* 無ければ無視 */ }
      try { voi.remove(target); } catch { /* 無ければ無視 */ }
      clearVoiBaseline(viewportIdRef.current);
    };
  }, [viewSyncEnabled, loading, compact, syncGroupId, stackKey]);

  // 選択した ROI の削除（Delete / Backspace）。タイルの数に関係なくリスナは 1 本。
  useEffect(() => (compact || syncGroupId ? undefined : installRoiDeleteKey()), [compact, syncGroupId]);

  useEffect(() => installEditUndoKeys(), []);

  // 画像表示用キーボード（スライダー単独表示のみ）: I=階調反転。Mod+Z は ROI・塗りの取り消し（editUndoKeys）。
  useEffect(() => {
    if (compact || syncGroupId) return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (matchesCombo("I", e)) {
        e.preventDefault();
        toggleInvert();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compact, syncGroupId]);

  // --- 操作（すべて affine = ViewPresentation 経由） ---
  const vp = () => viewportRef.current;
  // Fit: コンポーネントに合わせて 1.0・中央へ（回転/反転は保持）。
  const fit = () => {
    const v = vp();
    if (v) applyTransform(v, { zoom: 1, pan: [0, 0] });
  };
  // Reset: zoom/pan/回転/反転をすべて初期状態へ。
  const reset = () => {
    const v = vp();
    if (v) applyTransform(v, FIT_TRANSFORM);
  };
  const zoomBy = (f: number) => {
    const v = vp();
    if (v) applyTransform(v, { zoom: readTransform(v).zoom * f });
  };
  const rotate90 = () => {
    const v = vp();
    if (v) applyTransform(v, { rotation: (readTransform(v).rotation + 90) % 360 });
  };
  const flipH = () => {
    const v = vp();
    if (v) applyTransform(v, { flipHorizontal: !readTransform(v).flipHorizontal });
  };
  const flipV = () => {
    const v = vp();
    if (v) applyTransform(v, { flipVertical: !readTransform(v).flipVertical });
  };

  // W/L プリセット適用（モダリティ値=HU 等の windowCenter/Width）。
  const setWindowLevel = (center: number, width: number, origin: WindowOrigin = "user") => {
    const v = vp();
    if (!v || !(width > 0)) return;
    try {
      toneOf().leaveLut();
      setWindowSource(v.element, { origin });
      v.setProperties({ voiRange: rangeFromWindow(center, width, voiFunctionOfViewport(v)) });
      v.render();
      setVoi({ ww: width, wc: center });
    } catch {
      /* ignore */
    }
  };
  // 既定の窓へ戻す。DICOM の窓があればそれ（値と重ならず替えた場合は、替えた窓）、無ければ校正値の既定か、開いたときの窓。
  // 「DICOM の指定」の階調に戻してから、窓を戻す（表の表示に戻るなら窓は当てない）。
  const resetWindow = () => {
    if (!vp()) return;
    toneOf().present(null);
    if (toneOf().tone !== "voilut") resetWindowValues();
  };
  const resetWindowValues = () => {
    const v = vp();
    if (!v) return;
    const inf = infoRef.current;
    const dflt = defaultWindowRef.current;
    const hasHeader = inf?.windowCenter !== undefined && inf?.windowWidth !== undefined && inf.windowWidth > 0;
    if (!dflt?.source.reason) {
      if (hasHeader) {
        setWindowLevel(inf.windowCenter!, inf.windowWidth!, "header");
        return;
      }
      const imageId = imageIdsRef.current[indexRef.current];
      const suv = imageId ? suvForImageId(imageId) : undefined;
      if (suv) {
        applyCalibratedWindow(suv.type, suv.scale, imageId);
        return;
      }
    }
    if (!dflt) return;
    try {
      setWindowSource(v.element, dflt.source);
      v.setProperties({ voiRange: { lower: dflt.range.lower, upper: dflt.range.upper } });
      v.render();
      showVoi(dflt.range);
    } catch {
      /* ignore */
    }
  };
  // 表示状態ファイルの指定を当てる。反転と向きは書かれた値にする（トグルにしない。当て直しても戻らない）。
  const applyDisplay = (display: PresentationDisplay) => {
    const v = vp();
    if (!v) return;
    if (!isColorImage(infoRef.current)) {
      v.setProperties({ invert: display.invert });
      setInverted(display.invert);
      if (viewSyncEnabledRef.current) broadcastSeriesProperties(viewportIdRef.current, { invert: display.invert });
    }
    const voi = display.voi;
    if (voi) setWindowSource(v.element, { origin: "user" });
    toneOf().present(voi ? { hasWindow: !!voi.window, fn: voi.fn, lut: voi.lut } : null);
    if (voi?.window) setWindowLevel(voi.window.center, voi.window.width);
    applyTransform(v, { rotation: viewportRotation(display.rotation, display.flipHorizontal), flipHorizontal: display.flipHorizontal, flipVertical: false });
    v.render();
    applyTransformState(readTransform(v));
    scheduleCapture();
  };
  applyDisplayRef.current = applyDisplay;
  const applyPresentationState = (display: PresentationDisplay) => {
    if (!vp() || !toneReadyRef.current) pendingPresentationRef.current = display;
    else applyDisplay(display);
  };

  const applyWlPreset = (preset: { center: number; width: number; modality: string }) => {
    const modality = (infoRef.current?.modality ?? "").toUpperCase();
    if (preset.modality && modality && preset.modality !== modality) return;
    const imageId = imageIdsRef.current[indexRef.current];
    const w = presetWindow(preset, imageId ? suvForImageId(imageId)?.scale : undefined);
    setWindowLevel(w.center, w.width);
  };
  const applyDicomWindow = (index: number) => {
    const v = vp();
    const id = v?.getCurrentImageId?.() ?? imageIdsRef.current[indexRef.current];
    const w = id ? dicomWindowsOf(metaData.get("voiLutModule", id))[index] : undefined;
    if (w) setWindowLevel(w.center, w.width);
  };

  // 「範囲から自動」。指定されている間は、画像の上の枠がドラッグを受け取る（ROI やツールには届かない）。
  const [rangePick, setRangePickState] = useState<{ done: (r: RangePickResult) => void } | null>(null);
  const [rangeDrag, setRangeDrag] = useState<CanvasBox | null>(null);
  const setRangePick = (onPick: ((r: RangePickResult) => void) | null) => {
    setRangeDrag(null);
    setRangePickState(onPick ? { done: onPick } : null);
  };
  const windowOfRegion = (box: CanvasBox): RangePickResult => {
    const v = vp();
    const imageId = v?.getCurrentImageId?.() ?? imageIdsRef.current[indexRef.current];
    const rect = v ? computeImageRect(v) : null;
    if (!imageId || !rect || isColorImage(infoRef.current)) return { ok: false, reason: "unavailable" };
    const slice = readModalitySliceSync(imageId, { suv: false });
    if (!slice) return { ok: false, reason: "unavailable" };
    const values = pixelsInBox(slice.values, slice.width, slice.height, rect, box);
    const w = regionWindow(values, paddingRangeOf(imageId, { suv: false }));
    return w ? { ok: true, ...w } : { ok: false, reason: "empty" };
  };
  const pointIn = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  // 現在の表示 VOI と対象 imageId（W/L 調整ダイアログの初期化用）。
  const getWindowState = (): { imageId: string; center: number; width: number; source?: WindowOrigin } | null => {
    const v = vp();
    const imageId = imageIdsRef.current[indexRef.current];
    if (!v || !imageId) return null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const range = (v.getProperties() as any)?.voiRange;
    if (range && Number.isFinite(range.lower) && Number.isFinite(range.upper) && range.upper > range.lower) {
      return { imageId, ...windowFromRange(range, voiFunctionOfViewport(v)), source: getWindowSource(v.element)?.origin };
    }
    // まだ VOI 未確定なら DICOM 既定ウィンドウで代用。
    const inf = infoRef.current;
    if (inf?.windowCenter !== undefined && inf?.windowWidth !== undefined && inf.windowWidth > 0) {
      return { imageId, center: inf.windowCenter, width: inf.windowWidth };
    }
    return { imageId, center: 0, width: 1 };
  };

  const getToneState = (): ToneState | null => (viewportRef.current ? toneOf().state() : null);
  const setToneChoice = (choice: ToneChoice): void => {
    if (!viewportRef.current) return;
    toneOf().setChoice(choice);
    scheduleCapture();
  };
  const getToneRender = () => (viewportRef.current ? toneOf().render() : null);

  /** いま表示している窓 [lo, hi]（校正値の単位。voiRange は値 / SUV 係数の空間なので、係数を掛けて戻す）。無ければ null。 */
  const currentWindowValues = (): { lo: number; hi: number } | null => {
    const w = getWindowState();
    if (!w || !(w.width > 0)) return null;
    const scale = suvForImageId(w.imageId)?.scale || 1;
    return { lo: (w.center - w.width / 2) * scale, hi: (w.center + w.width / 2) * scale };
  };

  // SUV 校正ダイアログ用コンテキスト（表示中スライスの imageId・SeriesUID・モダリティ）。
  const getSuvContext = (): { imageId: string; seriesUid: string; modality: string } | null => {
    const imageId = imageIdsRef.current[indexRef.current];
    if (!imageId) return null;
    const seriesUid = seriesUidOf(imageId);
    if (!seriesUid) return null;
    return { imageId, seriesUid, modality: infoRef.current?.modality ?? "" };
  };

  // スタディの検査日（H6）。**DICOM のメタから読む**（画面の prop を引き回さない）:
  // 出所が 1 つになり、シリーズ/タイル構成が変わっても壊れない。解釈できない値は null。
  const studyDateOf = (imageId: string): string | null => {
    try {
      const m = metaData.get("generalStudyModule", imageId) as { studyDate?: unknown } | undefined;
      return dicomDateToIso(m?.studyDate);
    } catch {
      return null;
    }
  };

  // プラグイン host API（fw/plugin-architecture.md §7）の H1: いま何を表示しているか。
  // 対象の識別は tileId（=commandKey）側が持つので、ここではその中身だけを返す。
  const getTargetInfo = (): ViewerTargetInfo | null => {
    const imageId = imageIdsRef.current[indexRef.current];
    const ctx = roiContextRef.current;
    if (!imageId || !ctx) return null;
    return {
      patientKey: ctx.patientKey,
      studyUid: ctx.studyUid,
      studyDate: studyDateOf(imageId),
      seriesUid: ctx.seriesUid,
      seriesLabel: ctx.seriesLabel,
      imageId,
      // imageId の URL から取る（`viewer/imageId.ts` の単一入口）。cornerstone のメタデータ経由と
      // 違い**画素が読めていなくても解決できる**ので、開いた直後でも UID を渡せる。
      sopInstanceUid: sopUidFromImageId(imageId),
      apiBase: apiBase(),
      kind: "image",
      sliceIndex: indexRef.current,
      sliceCount: imageIdsRef.current.length,
      c: ctx.c,
      t: ctx.t,
      cCount: ctx.cCount,
      tCount: ctx.tCount,
      tLabel: ctx.tLabel,
      modality: infoRef.current?.modality ?? "",
    };
  };

  /**
   * H35: 表示中スライスの空間校正と**その出自**。
   *
   * <p>読み出しは `xaCalibrationProvider.calibrationForImageId()` に委譲する
   * （**校正の単一入口**。ここで `PixelSpacing` を直に読むと本体の表示とずれる）。
   * XA / XRF 以外は解決器を持たないので null＝「出自の概念が無い」を返す。
   */
  const getSpatialCalibration = (): ViewerSpatialCalibration | null => {
    const imageId = imageIdsRef.current[indexRef.current];
    if (!imageId) return null;
    const c = calibrationForImageId(imageId);
    return c ? toViewerSpatialCalibration(imageId, c) : null;
  };

  /**
   * H36: XA の表示状態（DSA・フレーム軸）。
   *
   * <p>DSA 中は合成 imageId になっており、**受け取った画素は差分**である。
   * タグは `readXaDsaTags` がネイティブフレームへ委譲して読む（合成 imageId のままでも通る）。
   */
  const getXaState = (): ViewerXaState | null => {
    const imageId = imageIdsRef.current[indexRef.current];
    if (!imageId) return null;
    const modality = (infoRef.current?.modality ?? "").toUpperCase();
    const dsa = dsaStateForImageId(imageId);
    // XA/XRF でなければ「無い」。DSA 合成中は modality が読めないことがあるので、
    // 合成であること自体を XA の証拠として扱う。
    if (!dsa && modality !== "XA" && modality !== "XRF") return null;
    const tags = readXaDsaTags(imageId);
    return {
      imageId,
      isSubtracted: !!dsa,
      maskFrames: dsa ? [...dsa.maskFrames] : [],
      shift: dsa ? [dsa.dx, dsa.dy] : [0, 0],
      logarithmic: dsa ? dsa.logarithmic : false,
      pixelIntensityRelationship: tags?.pixelIntensityRelationship ?? null,
      frameIndex: indexRef.current,
      frameCount: imageIdsRef.current.length,
    };
  };

  /**
   * H40: XA シネの時間軸（fps とその出自・各フレームの開始時刻）。
   *
   * <p>🔴 **DSA 表示中も返す。** 合成 imageId（`graphy-dsa:`）は元の URL を持たないので
   * そのままではタグが 1 つも読めない。`dsaNativeImageId()` でネイティブフレームへ委譲する
   * ——ここを忘れると「差分表示にした瞬間に fps が取れなくなる」という、
   * 画面では何も起きないのに解析だけが静かに落ちる壊れ方をする。
   * 造影のフレームカウントは背景が消えている DSA のほうが素直なので、**そこが取れないと困る**。
   *
   * <p>⚠️ dataSet が**プリウォーム前**なら null（`readXaCineSource` がキャッシュを見る）。
   * シネ再生を一度開けば温まる。ここで待たないのは、プラグインの問い合わせが
   * ネットワーク取得を誘発すると「押した瞬間に固まる」ため。
   */
  const getXaCine = (): ViewerXaCine | null => {
    const imageId = imageIdsRef.current[indexRef.current];
    if (!imageId) return null;
    const modality = (infoRef.current?.modality ?? "").toUpperCase();
    const dsa = dsaStateForImageId(imageId);
    if (!dsa && modality !== "XA" && modality !== "XRF") return null;
    const native = dsaNativeImageId(imageId) ?? imageId;
    const src = readXaCineSource(native);
    if (!src) return null;
    const { fps, source } = resolveXaFps(src);
    return {
      imageId,
      numberOfFrames: src.numberOfFrames,
      frameTimeMs: src.frameTimeMs ?? null,
      frameTimeVectorMs: src.frameTimeVectorMs ?? null,
      cineRate: src.cineRate ?? null,
      recommendedDisplayFrameRate: src.recommendedDisplayFrameRate ?? null,
      fps,
      fpsSource: source,
      frameStartTimesMs: frameStartTimesMs(src),
      uniform: isUniformFrameTime(src),
    };
  };

  /**
   * H41: 表示中フレームの投影幾何。DSA 表示中も、ネイティブフレームへ委譲して返す
   * （合成 imageId からはタグが読めないため。`getXaCine` と同じ理由）。
   * dataSet が**プリウォーム前**なら `missing: "noDataSet"`（0 で埋めずに理由を返す）。
   */
  const getXaGeometry = (): ViewerXaGeometry | null => {
    const imageId = imageIdsRef.current[indexRef.current];
    if (!imageId) return null;
    const modality = (infoRef.current?.modality ?? "").toUpperCase();
    const dsa = dsaStateForImageId(imageId);
    if (!dsa && modality !== "XA" && modality !== "XRF") return null;
    const native = dsaNativeImageId(imageId) ?? imageId;
    const frameIndex = indexRef.current;
    return { imageId, frameIndex, ...readXaViewGeometry(native, frameIndex) };
  };

  // colormap の内部登録名 → 公開する LUT 名。`graphy-lut-` は本体の実装詳細なので剥がす
  // （シリーズ Sync で他タイルから伝播した colormap も同じ規則の名前で来る）。
  const lutNameForPlugins = (colormapName: string | null): string | null => {
    if (!colormapName?.startsWith(LUT_COLORMAP_PREFIX)) return colormapName;
    const name = colormapName.slice(LUT_COLORMAP_PREFIX.length);
    const tag = name.lastIndexOf(USER_LUT_TAG); // 自作 LUT は「名前~u版.連番」。連番は内部の都合なので剥がす
    return tag >= 0 ? name.slice(0, tag) : name;
  };

  // H2: いまの表示状態。W/L は getWindowState と同じ「voiRange → 無ければ DICOM 既定」で解決する。
  const getViewState = (): ViewerViewState | null => {
    const v = vp();
    if (!v) return null;
    const w = getWindowState();
    const tr = readTransform(v);
    return {
      // 🔴 「画面に見えている範囲」は**本体が出す**。zoom/pan/rotation/flip/Fit を渡して
      //    プラグイン側に再計算させると、world 原点（IPP）と Fit の規約を本体の外で
      //    復元することになり、幾何を持たない XA で破綻する。
      visibleRegion: computeVisibleRegion(v),
      windowCenter: w?.center ?? 0,
      windowWidth: w?.width ?? 1,
      windowSource: getWindowSource(v.element)?.origin,
      voiFunction: ({ linear: "LINEAR", sigmoid: "SIGMOID", voilut: "VOI_LUT" } as const)[toneOf().tone],
      unit: calibratedUnit(infoRef.current),
      // 内部のグレースケール colormap は「LUT 未適用」として畳み、LUT は
      // 内部の登録名ではなく**ユーザーが選んだ LUT 名**（"10_Percent" 等）で返す。
      colormap: lutNameForPlugins(readColormapName(v, [GRAY_COLORMAP, GRAY_COLORMAP_M1])),
      invert: readInvert(v),
      flipH: tr.flipHorizontal,
      flipV: tr.flipVertical,
      rotation: tr.rotation,
      zoom: tr.zoom,
      pan: tr.pan,
    };
  };

  // H4a: プラグインの値マップを表示中スライスへ重ねる。
  // 「どのスライスに対する結果か」を imageId で束ねる: スライスを送ると隠れ、戻ると再表示される
  // （送った先の画像に他スライスの計算結果が重なって見えるのが最悪なので、そこを構造で防ぐ）。
  const showOverlay = (o: ViewerOverlay): boolean => {
    const imageId = imageIdsRef.current[indexRef.current];
    const inf = infoRef.current;
    if (!imageId || !o?.data || !(o.rows > 0) || !(o.cols > 0)) return false;
    if (o.data.length !== o.rows * o.cols) return false;
    // 現在スライスの格子と一致しないマップは拒否する（勝手に伸縮すると座標の意味が壊れる）。
    if (inf?.rows !== undefined && inf?.columns !== undefined && (inf.rows !== o.rows || inf.columns !== o.cols)) {
      return false;
    }
    setPluginOverlay({
      imageId,
      data: o.data,
      rows: o.rows,
      cols: o.cols,
      window: o.window ?? autoWindow(o.data),
      colormap: o.colormap ?? null,
      opacity: o.opacity ?? 0.5,
      label: o.label,
    });
    return true;
  };
  const clearOverlay = () => setPluginOverlay(null);

  // H4b: 処理結果を派生シリーズとして保存する。**同意は画面側で取ってから来る**。
  // 幾何（IPP/IOP/PixelSpacing/厚み）はプラグインに書かせず、元シリーズから引き継ぐ
  // （座標を組ませると実空間の意味が壊れた派生シリーズを保管庫に作れてしまう）。
  // 保存要求の検証。**同意を求める前に**画面側がこれを呼ぶ（通らない要求で
  // ユーザーに確認ダイアログを見せないため）。saveDerivedSeries でも再度通す（多重防御）。
  const validateDerivedSeries = (req: ViewerDerivedSeriesRequest): string | null => {
    const ctx = roiContextRef.current;
    const ids = imageIdsRef.current;
    if (!ctx) return "no series context";
    if (!req?.frames?.length) return "frames is empty";
    if (!(req.rows > 0) || !(req.cols > 0)) return "rows/cols is invalid";
    const inf = infoRef.current;
    // 元スライスと同じ格子でなければ拒否（幾何を引き継ぐ前提が崩れる）。
    if (inf?.rows !== undefined && inf?.columns !== undefined && (inf.rows !== req.rows || inf.columns !== req.cols)) {
      return `rows/cols must match the source slice (${inf.rows}x${inf.columns})`;
    }
    for (const f of req.frames) {
      if (resolveSliceIndex(f.sliceIndex, indexRef.current, ids.length) === null) {
        return `sliceIndex out of range: ${f.sliceIndex}`;
      }
      if (f.data?.length !== req.rows * req.cols) {
        return "data length must be rows*cols";
      }
    }
    // NaN（データ無し）を含むなら背景値の明示が必須。既定を持たせない理由は
    // ViewerDerivedSeriesRequest.background の doc を参照（閾値マスクで背景が閾値に化ける事故）。
    if (req.background === undefined && hasNonFinite(req.frames.map((f) => f.data))) {
      return "frames contain NaN; specify `background` (the value to store where there is no data)";
    }
    if (req.background !== undefined && !Number.isFinite(req.background)) {
      return "background must be a finite number";
    }
    if (req.diffusionBValue !== undefined && !(Number.isFinite(req.diffusionBValue) && req.diffusionBValue >= 0)) {
      return "diffusionBValue must be a finite number >= 0";
    }
    if (req.window !== undefined && !(Number.isFinite(req.window.center) && Number.isFinite(req.window.width) && req.window.width > 0)) {
      return "window must have a finite center and a finite width > 0";
    }
    const stored = storedUnitOf(req.unit, suvForImageId(ids[resolveSliceIndex(req.frames[0].sliceIndex, indexRef.current, ids.length)!]));
    return stored.ok ? null : stored.error;
  };

  const saveDerivedSeries = async (
    req: ViewerDerivedSeriesRequest,
    producer: { id: string; name: string; version: string },
  ): Promise<ViewerDerivedSeriesResult> => {
    const ctx = roiContextRef.current;
    const ids = imageIdsRef.current;
    const invalid = validateDerivedSeries(req);
    if (invalid || !ctx) return { ok: false, error: invalid ?? "no series context" };
    const inf = infoRef.current;
    // 面内間隔・向きは元スライスの imagePlaneModule から。IOP が無いシリーズ（動画等）は
    // 幾何なしで保存する（backend が IOP/IPP/FrameOfReference を書かない＝空間登録を偽装しない）。
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const plane = (id: string): any => metaData.get("imagePlaneModule", id);
    const p0 = plane(ids[req.frames[0].sliceIndex]);
    const rowCos = p0?.rowCosines as number[] | undefined;
    const colCos = p0?.columnCosines as number[] | undefined;
    const iop = rowCos && colCos ? [...rowCos, ...colCos] : [];
    const pixelSpacing = [
      inf?.rowPixelSpacing ?? p0?.rowPixelSpacing ?? 1,
      inf?.columnPixelSpacing ?? p0?.columnPixelSpacing ?? 1,
    ];
    const stored = storedUnitOf(req.unit, suvForImageId(ids[req.frames[0].sliceIndex]));
    if (!stored.ok) return { ok: false, error: stored.error };
    const { divide } = stored;
    const data = divide === 1 ? req.frames.map((f) => f.data) : req.frames.map((f) => f.data.map((v) => v / divide));
    const encoded = encodeForSave(data, { unit: stored.rescaleType ?? "" }, { background: req.background === undefined ? undefined : req.background / divide });
    const frames = req.frames.map((f, k) => ({
      instanceNumber: k + 1,
      imagePositionPatient: (plane(ids[f.sliceIndex])?.imagePositionPatient as number[] | undefined) ?? null,
      pixels: framePixelsBase64(encoded.frames[k]),
    }));
    try {
      const res = await httpSend<{ seriesInstanceUid: string; sopInstanceUids: string[] }>(
        "/api/series/derived",
        "POST",
        {
          studyInstanceUid: ctx.studyUid,
          seriesInstanceUid: ctx.seriesUid,
          seriesDescription: req.seriesDescription,
          seriesNumber: null,
          rows: req.rows,
          columns: req.cols,
          pixelSpacing,
          sliceThickness: inf?.sliceThickness ?? inf?.sliceSpacing ?? 1,
          spacingBetweenSlices: inf?.sliceSpacing ?? inf?.sliceThickness ?? 1,
          imageOrientationPatient: iop,
          derivationDescription: req.derivationDescription ?? null,
          // 量子化した場合は係数を渡す（backend 既定は恒等）。
          rescaleSlope: encoded.rescaleSlope,
          rescaleIntercept: encoded.rescaleIntercept,
          rescaleType: encoded.rescaleType,
          // 背景（NaN 埋め）は DICOM のパディング値として明示する。
          pixelPaddingValue: encoded.pixelPaddingValue,
          diffusionBValue: req.diffusionBValue ?? null,
          // 保存する値の単位での窓。無ければ backend は窓を書かない（元の窓も引き継がない）。
          windowCenter: req.window ? req.window.center / divide : null,
          windowWidth: req.window ? req.window.width / divide : null,
          producer: withAlgorithm(producer, req),
          frames,
        },
      );
      emitDbChanged({ reason: "series-create", studyUids: [ctx.studyUid] });
      return {
        ok: true,
        seriesInstanceUid: res.seriesInstanceUid,
        instanceCount: res.sopInstanceUids.length,
      };
    } catch (e) {
      return { ok: false, error: String(e) };
    }
  };

  /**
   * H9: 計測レポート（DICOM SR）として保存する。
   *
   * <p>**DICOM はここでは組み立てない**（backend が作る）。フロントがやるのは
   * 「どのスタディに付けるか」の解決と、シリーズ UID が欠けている計測グループの補完。
   * ROI は表示中シリーズのものなので、プラグインが series/sop を省略しても本体が埋められる。
   */
  const saveEncapsulatedPdf = async (
    req: ViewerPdfDocumentRequest,
    producer: { id: string; name: string; version: string },
  ): Promise<ViewerSrResult> => {
    const ctx = roiContextRef.current;
    if (!ctx) return { ok: false, error: "no series context" };
    const mismatch = studyMismatch(req.studyInstanceUid, ctx.studyUid);
    if (mismatch) return { ok: false, error: mismatch };
    try {
      const res = await httpSend<{ seriesInstanceUid: string; sopInstanceUid: string }>("/api/documents/pdf", "POST", {
        studyInstanceUid: ctx.studyUid,
        seriesDescription: req.seriesDescription ?? "Report",
        documentTitle: req.documentTitle ?? null,
        pdfBase64: bytesToBase64(req.pdf),
        producer,
      });
      emitDbChanged({ reason: "series-create", studyUids: [ctx.studyUid] });
      return { ok: true, seriesInstanceUid: res.seriesInstanceUid, sopInstanceUid: res.sopInstanceUid };
    } catch (e) {
      return { ok: false, error: String(e) };
    }
  };

  const saveStructuredReport = async (
    req: ViewerSrRequest,
    producer: { id: string; name: string; version: string },
  ): Promise<ViewerSrResult> => {
    const ctx = roiContextRef.current;
    if (!ctx) return { ok: false, error: "no series context" };
    const mismatch = studyMismatch(req.studyInstanceUid, ctx.studyUid);
    if (mismatch) return { ok: false, error: mismatch };
    if ((req.groups?.length ?? 0) === 0 && (req.findings?.length ?? 0) === 0) {
      return { ok: false, error: "groups か findings のどちらかが必要です" };
    }
    try {
      const res = await httpSend<{ seriesInstanceUid: string; sopInstanceUid: string }>(
        "/api/sr/measurement-report",
        "POST",
        {
          studyInstanceUid: ctx.studyUid,
          seriesDescription: req.seriesDescription ?? "Measurement Report",
          documentTitle: req.documentTitle ?? null,
          observerName: req.observerName ?? null,
          groups: (req.groups ?? []).map((g) => srGroupPayload(g, ctx)),
          findings: req.findings ?? [],
          producer: withAlgorithm(producer, req),
        },
      );
      emitDbChanged({ reason: "series-create", studyUids: [ctx.studyUid] });
      return { ok: true, seriesInstanceUid: res.seriesInstanceUid, sopInstanceUid: res.sopInstanceUid };
    } catch (e) {
      return { ok: false, error: String(e) };
    }
  };

  /**
   * 参照 SOP が「いまこのタイルが開いている並び」に無ければ、その 1 つ目を返す（無ければ null）。
   *
   * <p>🔴 **プラグインの書き込み経路（H37 / H38）はすべてこれを通す。** backend の writer は
   * 参照インスタンスから患者・スタディを継承するので、他患者の SOP を渡せると
   * **その患者の検査にレポートや表示状態が生える**。
   *
   * <p>🚨 DSA 表示中は並びが**合成 imageId**（`graphy-dsa:`）で URL を持たないため、
   * ネイティブへ解決してから突き合わせる。しないと**差分を表示している間だけ保存が全部拒否される**
   * （本体の解析ダイアログはネイティブの並びを別に持っているので、この経路にしか出ない）。
   */
  const firstUnopenedSop = (refs: (string | null | undefined)[]): string | null => {
    const known = new Set(
      imageIdsRef.current
        .map((id) => sopUidFromImageId(dsaNativeImageId(id) ?? id))
        .filter((v): v is string => !!v),
    );
    for (const sop of refs) {
      if (!sop || !known.has(sop)) return sop ?? "(none)";
    }
    return null;
  };

  /**
   * H38: 表示状態（XA GSPS）を **本体と同じ器** で保存する。
   *
   * <p>DSA のマスク・ピクセルシフト・VOI・空間校正・描画が入る唯一の器なので、
   * 「解析結果を再現できる」ようにするにはこれが要る（§14.1）。
   */
  const savePresentationState = async (
    req: ViewerPresentationStateRequest,
    producer: { id: string; name: string; version: string },
  ): Promise<ViewerSrResult> => {
    const ctx = roiContextRef.current;
    if (!ctx) return { ok: false, error: "no series context" };
    const bad = firstUnopenedSop([req.sopInstanceUid]);
    if (bad !== null) {
      return { ok: false, error: `referenced SOP is not open in this tile: ${bad}` };
    }
    try {
      const res = await createPluginXaPresentationState({
        producer,
        presentation: { ...req, studyInstanceUid: ctx.studyUid },
      });
      emitDbChanged({ reason: "series-create", studyUids: [ctx.studyUid] });
      return { ok: true, seriesInstanceUid: res.seriesInstanceUid, sopInstanceUid: res.sopInstanceUid };
    } catch (e) {
      return { ok: false, error: String(e) };
    }
  };

  /**
   * H39: 解析結果をレポートの登録簿へ積む（A14 の入口）。
   *
   * <p>**DICOM は書かない**ので確認ダイアログは出さない——レポートへ実際に差し込むのは
   * 利用者の操作（レポート画面の「解析結果を差し込む」）で、ここはその候補に載せるだけ。
   *
   * <p>host が入れるもの（プラグインに任せない）は {@link buildPluginAnalysisRecord} を参照。
   * 🔴 とくに **id の名前空間**——登録簿は id が同じ記録を置き換えるので、素通しにすると
   * **プラグインが本体の解析結果を差し替えられる**（レポートに載る値が黙って変わる）。
   */
  const publishPluginAnalysis = (
    input: PluginAnalysisInput,
    producer: { id: string; name: string; version: string },
  ): { ok: boolean; error?: string } => {
    const ctx = roiContextRef.current;
    if (!ctx) return { ok: false, error: "no series context" };
    const bad = firstUnopenedSop(input.sopInstanceUids ?? []);
    if (bad !== null) {
      // レポートに「見ていない画像を参照した」と書かせない。
      return { ok: false, error: `referenced SOP is not open in this tile: ${bad}` };
    }
    const built = buildPluginAnalysisRecord(
      input,
      { studyUid: ctx.studyUid, seriesUid: ctx.seriesUid },
      producer,
      {
        pluginLabel: t("viewer2d.menu.plugins"),
        researchOnly: t("report.analysis.caveat.researchOnly"),
      },
      Date.now(),
    );
    if (!built.ok) return { ok: false, error: built.error };
    try {
      publishAnalysisResult(built.record);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: String(e) };
    }
  };

  /**
   * H37: アンギオ解析の結果を **本体と同じ SR** として保存する。
   *
   * <p>🔴 **参照 SOP は「このタイルが開いている並び」か「同じスタディ」の中に無ければ拒否する。**
   * 書き手（backend）は参照インスタンスから患者・スタディを継承するので、他患者の SOP を
   * 渡されると**その患者の検査にレポートが生える**。プラグインは本体と同じ権限で動く
   * （サンドボックス未実装）ため、ここで塞ぐ。H10 の「開いているタイルからのみ解決」と同じ考え方。
   *
   * <p>スタディ UID はプラグインから受け取らず、表示中のものを入れる。
   */
  const saveAngioReport = async (
    req: ViewerAngioReportRequest,
    producer: { id: string; name: string; version: string },
  ): Promise<ViewerSrResult> => {
    const ctx = roiContextRef.current;
    if (!ctx) return { ok: false, error: "no series context" };
    const refs =
      req.kind === "qca3d"
        ? [req.qca3d.viewASopInstanceUid, req.qca3d.viewBSopInstanceUid]
        : [req.kind === "qca" ? req.qca.sopInstanceUid : req.qlv.sopInstanceUid];
    // 開いていない SOP（3D QCA の方向 B など）は、同じスタディに実在すれば通す。
    if (firstUnopenedSop(refs) !== null) {
      try {
        const outside = await firstSopOutsideStudy(refs, ctx.studyUid, {
          listSeriesUids: async (st) => (await fetchSeries(st)).map((x) => x.seriesInstanceUid),
          listSopUids: async (st, se) => (await fetchInstances(st, se)).map((x) => x.sopInstanceUid),
        });
        if (outside !== null) return { ok: false, error: `referenced SOP is not in this study: ${outside}` };
      } catch (e) {
        return { ok: false, error: `could not verify referenced SOPs: ${String(e)}` };
      }
    }
    const study = ctx.studyUid;
    const body: AngioPluginSrRequest = { kind: req.kind, producer };
    if (req.kind === "qca") body.qca = { ...req.qca, studyInstanceUid: study };
    else if (req.kind === "qlv") body.qlv = { ...req.qlv, studyInstanceUid: study };
    else body.qca3d = { ...req.qca3d, studyInstanceUid: study };
    try {
      const res = await createPluginAngioSr(body);
      emitDbChanged({ reason: "series-create", studyUids: [study] });
      return { ok: true, seriesInstanceUid: res.seriesInstanceUid, sopInstanceUid: res.sopInstanceUid };
    } catch (e) {
      return { ok: false, error: String(e) };
    }
  };

  // H3: スライス 1 枚の校正済み画素。**読み出しは pixelCalibration に委譲する**
  // （getPixelData() へ直接 slope/intercept を掛けると preScale と二重適用になり CT が
  // 約 −1024 ずれる既知事故。校正の単一入口を必ず通す＝CLAUDE.md のルール 2）。
  const getPixelData = async (opts?: ViewerPixelDataOptions): Promise<ViewerPixelData | null> => {
    const ids = imageIdsRef.current;
    const index = resolveSliceIndex(opts?.sliceIndex, indexRef.current, ids.length);
    if (index === null) return null;
    const imageId = ids[index];
    if (!imageId) return null;
    const slice = await readModalitySlice(imageId);
    if (!slice) return null;
    // 幾何は表示中スライスの ImageInfo から。要求スライスが別でも面内間隔は同一シリーズで共通、
    // スライス間隔もシリーズ単位の値なので流用できる（非等間隔シリーズは sliceSpacing の
    // 導出元 sliceSpacingSource を参照する運用＝ImageInfoPanel と同じ扱い）。
    const inf = index === indexRef.current ? infoRef.current : readImageInfo(imageId);
    return {
      imageId,
      sliceIndex: index,
      rows: slice.height,
      cols: slice.width,
      data: slice.values,
      unit: slice.unit,
      spacing: [
        inf?.columnPixelSpacing ?? null,
        inf?.rowPixelSpacing ?? null,
        infoRef.current?.sliceSpacing ?? null,
      ],
      // **間隔で代用しない**（sliceSpacing は IPP 差や SpacingBetweenSlices から導出するため
      // ギャップのある収集で厚さと一致しない）。無ければ null を渡し、
      // 「厚さが分からない」ことをプラグイン側が判断できるようにする。
      sliceThickness: inf?.sliceThickness ?? null,
      // 要求したスライス自身の位置（表示中スライスの値を流用しない）。H10 のボリュームとの対応づけに使う。
      ipp: sliceIppOf(imageId),
    };
  };

  // H5: このタイルが表示中のスタックに乗っている ROI（計測・幾何注釈）。
  // **幾何の算出は roiRead に委譲する**（長径・短径をプラグイン側に書かせると本体の計測値と
  // ずれたときどちらが正しいか言えなくなる＝計測の単一入口。CLAUDE.md のルール 3 と同趣旨）。
  // H80 / H81: ラベルマップ（Wand・ブラシ）のセグメント。**このタイルが今表示しているスタック**に乗っているものだけ。
  const listSegments = (): PluginSegment[] => listSegmentsForStack(cornerstoneSegmentAccess, imageIdsRef.current);
  const loadSegmentMask = (segmentationId: string, segmentIndex: number): PluginSegmentMask | null =>
    readSegmentMask(cornerstoneSegmentAccess, imageIdsRef.current, segmentationId, segmentIndex);

  const getRois = (): ViewerRoi[] => {
    const ctx = roiContextRef.current;
    const ids = imageIdsRef.current;
    if (!ctx || !ids.length) return [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let all: any[];
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      all = csAnnotation.state.getAllAnnotations() as any[];
    } catch {
      return [];
    }
    const out: ViewerRoi[] = [];
    for (const a of all) {
      const uid = a?.annotationUID as string | undefined;
      const refId = a?.metadata?.referencedImageId as string | undefined;
      if (!uid || !refId) continue;
      // このタイルが表示中のスタックに乗っていない ROI（別シリーズ・別 c/t）は出さない。
      const sliceIndex = ids.indexOf(refId);
      if (sliceIndex < 0) continue;
      const world = (a.data?.contour?.polyline ?? a.data?.handles?.points ?? []) as number[][];
      if (!world.length) continue;
      // 面内間隔は ROI が乗っているスライスの ImageInfo から（表示中スライスなら使い回す）。
      const inf = sliceIndex === indexRef.current ? infoRef.current : readImageInfo(refId);
      const sx = inf?.columnPixelSpacing ?? null;
      const sy = inf?.rowPixelSpacing ?? null;
      // 🚨 **XA には幾何（IPP/IOP）が無いことがある**。そのとき `worldToImageCoords` は
      //    1 点も変換できず、**計測が丸ごと落ちる**（実機で判明・2026-08-25）。
      //    その換算は `roiRead.roiPointsPx()` に集約してある（統計エンジンも同じものを通る）。
      // 幾何の無いシリーズの換算は world の基準の間隔で（計測の sx/sy＝校正値とは別。読み込みの後の校正でずれる）
      const basis = worldSpacingOf(refId);
      const points = roiPointsPx(
        world,
        (w) => worldToImageCoords(refId, w as Types.Point3) as [number, number],
        basis.col,
        basis.row,
      );
      if (!points.length) continue;
      const stats = readRoiStats(a.data?.cachedStats, refId);
      // 画素統計と面積は**本体の統計エンジン**から出す（`fw/roi-stats-design.md` §7）。
      // Cornerstone の cachedStats は SUV 校正を知らないので、PET を SUV 校正しても
      // 平均は Bq/mL のまま流れていた——例外も警告も出ずに違う値が使われる種類の事故。
      // キャッシュに無ければ同期計算を試み、それも駄目なら**出さない**
      // （cachedStats へフォールバックすると単位系が黙って混ざる）。
      const own = getRoiStats(uid) ?? computeRoiStatsNow(uid);
      const tool = (a.metadata?.toolName as string) ?? "";
      // 形状ベースの長径・短径は「輪郭として意味づけられるツール」だけに出す
      // （Bidirectional の 4 ハンドルの最遠距離はユーザーが引いた長軸より長くなり得る）。
      const cal = hasShapeCalipers(tool) ? computeCalipers(caliperPointsPx(tool, points, basis), sx, sy) : null;
      // ツール値の length / shortAxis は **mm のときだけ**出す。画素間隔が無いシリーズでは
      // Cornerstone が px で計算するため、そのまま mm として渡すと単位が壊れる。
      const toolMm = stats.lengthUnit === undefined || stats.lengthUnit === "mm";
      const meta = getRoiMaskMeta(uid);
      // 🚨 XA のフレーム imageId（`.../instances/{sop}/file&frame=N`）では
      //    `sopCommonModule` が解決できず **SOP UID が null になる**（実機で判明・2026-08-25）。
      //    プラグインは ROI から参照インスタンスを名指しするので、これが null だと
      //    **アンギオの保存経路（H37 / H38 / H39）が丸ごと使えない**。
      //    imageId の URL は構成上 SOP を含んでいるので、そこから拾い直す
      //    （本体自身も `SeriesViewer` の保存でこの経路を使っている）。
      const sop =
        (metaData.get("sopCommonModule", refId) as { sopInstanceUID?: string } | undefined)?.sopInstanceUID ??
        sopUidFromImageId(dsaNativeImageId(refId) ?? refId) ??
        undefined;
      let visible = true;
      try {
        visible = csAnnotation.visibility.isAnnotationVisible(uid) ?? true;
      } catch {
        /* 既定 true */
      }
      out.push({
        roiUid: uid,
        tool,
        label: meta?.label ?? null,
        patientKey: ctx.patientKey,
        studyUid: ctx.studyUid,
        studyDate: studyDateOf(refId),
        seriesUid: ctx.seriesUid,
        sopInstanceUid: sop ?? null,
        sliceIndex,
        provenance: provenanceOf(meta?.custom),
        review: reviewOf(meta?.custom),
        zScope: meta?.scope?.z ?? null,
        c: ctx.c,
        t: ctx.t,
        // 契約（ViewerRoi.points）は可変タプルなので、readonly の内部表現から写して渡す。
        points: points.map((p) => [p[0], p[1]] as [number, number]),
        // 患者 LPS（mm）の頂点。幾何の無い画像（XA など）は undefined（H82 の projectPoints へ渡す入力）。
        verticesLps: roiVerticesLps(world, planeHasGeometry(metaData.get("imagePlaneModule", refId) as Parameters<typeof planeHasGeometry>[0])),
        spacing: [sx, sy],
        measurements: {
          length: toolMm ? stats.length : undefined,
          shortAxis: toolMm ? stats.width : undefined,
          longAxisMm: cal?.longAxisMm,
          shortAxisMm: cal?.shortAxisMm,
          longAxisEnds: cal?.longAxisEnds as [[number, number], [number, number]] | undefined,
          // 面積はメッシュ（閉多角形）から。未校正では mm² を出さない（§4.2）。
          area: own?.geometry.areaMm2,
          perimeterMm: own?.geometry.kind === "area" ? own.geometry.perimeterMm : undefined,
          minWidthMm: own?.geometry.minWidthMm,
          areaDiameterMm: own?.geometry.areaDiameterMm,
          perimeterDiameterMm: own?.geometry.perimeterDiameterMm,
          mean: own?.values?.mean,
          stdDev: own?.values?.sd,
          min: own?.values?.min,
          max: own?.values?.max,
          unit: own?.values?.unit,
        },
        visible,
      });
    }
    // プラグインが安定した順序を前提にできるよう、スライス→UID で並べる
    // （Cornerstone の列挙順はツール登録順に依存し、契約として保証できない）。
    out.sort((p, q) => (p.sliceIndex - q.sliceIndex) || (p.roiUid < q.roiUid ? -1 : p.roiUid > q.roiUid ? 1 : 0));
    return out;
  };

  // H5: ROI に紐付くプラグイン属性。名前空間の付与/剥がしは roiRead の純関数へ委譲する
  // （プラグインが本体や他プラグインのキーを踏めないようにするのは host の責任なので、
  // その規則はテストで固定してある＝`roiRead.test.ts`）。
  const getRoiMeta = (roiUid: string, pluginId: string): Record<string, string> =>
    pickPluginMeta(getRoiMaskMeta(roiUid)?.custom, pluginId);

  const setRoiMeta = (roiUid: string, pluginId: string, patch: Record<string, string>): boolean => {
    try {
      if (!csAnnotation.state.getAnnotation(roiUid)) return false;
    } catch {
      return false;
    }
    setRoiMaskMeta(roiUid, { custom: buildPluginMeta(pluginId, patch) });
    return true;
  };

  // 校正の付与時に既定ウィンドウを適用する。voiRange はモダリティ値(Bq/mL)空間のため、
  // 校正値 = modalityValue×scale の逆算で設定する。SUV は 0〜7（本家 setSUVFactor 準拠）、
  // %ID/cc は表示中スライスの分布から決める（defaultCalibratedWindow）。
  const applyCalibratedWindow = (type: SuvType | "suvr", scale: number, imageId: string) => {
    const v = vp();
    if (!v) return;
    const w = defaultCalibratedWindow(type, scale, readModalitySliceSync(imageId)?.values);
    if (!w) return;
    try {
      setWindowSource(v.element, { origin: "computed" });
      v.setProperties({ voiRange: { lower: w.lower, upper: w.upper } });
      v.render();
      showVoi(w);
    } catch {
      /* ignore */
    }
  };

  // 操作/計測/ブラシツールの切替（左ドラッグ割当）。中・右ボタンは設定のツール（既定は Pan・Zoom）をナビ用に常時維持。
  // ブラシ/消しゴムは BrushTool に集約（消しゴム=ERASE ストラテジ）。選択時に labelmap を保証。
  const setActiveTool = (toolName: string) => {
    const tg = ToolGroupManager.getToolGroup(`${viewportIdRef.current}-tg`);
    if (!tg) return;
    const isBrush = toolName === BrushTool.toolName;
    const isEraser = toolName === ERASER_TOOL_ID;
    const isWand2d = toolName === WAND2D_TOOL_ID;
    const isWand3d = toolName === WAND3D_TOOL_ID;
    const isWand = isWand2d || isWand3d;
    const isLevelSet = toolName === LEVELSET2D_TOOL_ID;
    const isScissors = toolName === SCISSORS_TOOL_ID;
    const scissors = getScissors();
    // ThickSlab（合成スライス）有効中は ROI・計測・ブラシ・Wand・Level Sets の作成/編集をブロックする。
    // 合成画像は単一の実スライス(SOP)に一意対応せず、描いた注釈を安全に保存できないため。
    const isAnnotationTool = MEASURE_TOOLS.includes(toolName) || toolName === SculptorTool.toolName || TEXT_TOOLS.includes(toolName) || isBrush || isEraser || isWand || isLevelSet || isScissors;
    const blockKind = annotationBlockKind();
    if (blockKind && isAnnotationTool) {
      emitToast(t(`series.${blockKind}.roiBlocked`));
      return;
    }
    const primary = physicalPrimaryTool(toolName);
    const applyBindings = () => {
      try {
        const isPan = primary === PanTool.toolName;
        // 左=primary、中・右は設定のツール。Pan・Zoom を左に選んだときは、その左割り当てに中・右が足される。
        applyMouseBindings(tg, PRIMARY_TOOLS, primary, getMouseBindings(), { touchZoom: true });
        if (isBrush || isEraser) {
          tg.setToolConfiguration(BrushTool.toolName, {
            activeStrategy: isEraser ? "ERASE_INSIDE_CIRCLE" : "FILL_INSIDE_CIRCLE",
          });
        }
        if (isScissors) {
          tg.setToolConfiguration(primary, { activeStrategy: scissorsStrategy(scissors.op) });
        }
        if (isWand) {
          tg.setToolConfiguration(WandTool.toolName, { mode: isWand3d ? "3d" : "2d" }, true);
        }
        setPanMode(isPan);
      } catch {
        /* ツールグループ未準備時は無視 */
      }
    };
    // 3D Wand は動画（フレームが時間方向）では使えない。時間を z とみなして塗ってしまうため弾く。
    if (isWand3d && frameStackRef.current) {
      emitToast(t("viewer2d.tool.wand3dVideo"));
      return;
    }
    // 3D Wand は規則的ボリュームでないシリーズでは動かない（source を volume 走査できない）。UI で弾く。
    if (isWand3d && !utilities.isValidVolume(imageIdsRef.current)) {
      emitToast(t("viewer2d.tool.needVolume"));
      return;
    }
    // 球は前後のスライスにも及ぶので、3D Wand と同じく動画・規則的でないシリーズでは使えない。
    if (isScissors && scissors.shape === "sphere") {
      if (frameStackRef.current || !utilities.isValidVolume(imageIdsRef.current)) {
        emitToast(t("viewer2d.tool.needVolume"));
        return;
      }
    }
    setScissorsActive(isScissors);
    // Wand/Level Sets 以外のツールへ切り替えるときは、開いているセッションを確定して閉じる。
    if (!isWand) commitWand();
    commitThreshold(); // 開いたままのしきい値ダイアログは確定して閉じる（Wand と同じ）
    if (!isLevelSet) commitLevelSet();
    activeToolRef.current = toolName; // per-tile Pan↔W/L 切替の抑止判定＋スタック再構築時の復元に使う。
    if (isBrush || isEraser || isWand || isLevelSet || isScissors) {
      // 現在スタックの塗り先を準備してからブラシ/Wand/Level Sets を有効化する（ROI は描き始めるまで作らない）。
      void prepareStackSegmentation(viewportIdRef.current, imageIdsRef.current, { keepTarget: true }).then(applyBindings);
    } else {
      applyBindings();
    }
  };
  setActiveToolRef.current = setActiveTool;
  // ダイアログで形・操作を変えたら、Scissors が有効なタイルのツール割当を張り直す。
  // active の切替（setActiveTool 自身が立てる）では張り直さない。ツール切替の途中で自分を呼び戻してしまう。
  useEffect(() => {
    let prev = getScissors();
    return subscribeScissors(() => {
      const cur = getScissors();
      const changed = cur.shape !== prev.shape || cur.op !== prev.op;
      prev = cur;
      if (changed && activeToolRef.current === SCISSORS_TOOL_ID) setActiveToolRef.current?.(SCISSORS_TOOL_ID);
    });
  }, []);

  // 中・右ボタンの割り当てが設定で変わったら（読み込み完了・設定画面・他ウィンドウ）、いまの左ツールのまま張り直す。
  useEffect(() => {
    void ensureMouseBindingsLoaded();
    return subscribeMouseBindings(() => {
      const tg = ToolGroupManager.getToolGroup(`${viewportIdRef.current}-tg`);
      if (!tg) return;
      try {
        applyMouseBindings(tg, PRIMARY_TOOLS, physicalPrimaryTool(activeToolRef.current), getMouseBindings(), { touchZoom: true });
      } catch {
        /* ツールグループ未準備時は無視 */
      }
    });
  }, []);

  const getBrushBounds = (): BrushBounds | null => {
    const id = viewportRef.current?.getCurrentImageId?.();
    const image = id ? (cache.getImage(id) as { columns?: number; rows?: number } | undefined) : undefined;
    if (!id || !image?.columns || !image.rows) return null;
    const plane = metaData.get("imagePlaneModule", id) as { columnPixelSpacing?: number; rowPixelSpacing?: number; usingDefaultValues?: boolean } | undefined;
    const col = plane?.columnPixelSpacing, row = plane?.rowPixelSpacing;
    return brushBounds({ cols: image.columns, rows: image.rows, spacing: !plane?.usingDefaultValues && col && row ? { col, row } : null });
  };
  // ブラシの直径。上流の「径」は半径。
  const setBrushSize = (diameter: number) => {
    try {
      csToolsUtilities.segmentation.setBrushSizeForToolGroup(`${viewportIdRef.current}-tg`, diameter / 2);
    } catch {
      /* ignore */
    }
  };
  // Wand のトレランスは Wand ダイアログ（seed 記憶＋動的 Update）へ移行したため、これは互換用の no-op。
  const setWandTolerance = (_tol: number) => {
    try {
      void _tol;
    } catch {
      /* ignore */
    }
  };
  /**
   * ROI を選択状態にする（ハイライト）。`null` で選択解除。
   *
   * <p>選択の実体は Cornerstone の annotation selection なので、**本体の選択表示と一致する**
   * （プラグイン独自のハイライトを重ねない）。結果一覧から「この ROI」を示す用途。
   */
  const selectRoi = (roiUid: string | null, exclusive = true) => {
    try {
      if (roiUid === null) {
        for (const uid of csAnnotation.selection.getAnnotationsSelected() ?? []) {
          csAnnotation.selection.setAnnotationSelected(uid, false);
        }
      } else {
        csAnnotation.selection.setAnnotationSelected(roiUid, true, !exclusive);
      }
      vp()?.render();
      // **注釈は別ループで描かれる**ので、画像の render だけでは選択解除された ROI の色が
      // 更新されない（同じスライス内で選択を移すと、前の ROI が選択色のまま残る。実機で発覚）。
      csToolsUtilities.triggerAnnotationRenderForViewportIds([viewportIdRef.current]);
    } catch {
      /* 選択できなくても致命的ではない */
    }
  };

  /** ROI が乗っているスライスの、このタイルのスタック内の番号（乗っていなければ undefined）。 */
  const stackIndexOfRoi = (roiUid: string): number | undefined => {
    const refId = (csAnnotation.state as { getAnnotation(uid: string): { metadata?: { referencedImageId?: string } } | undefined })
      .getAnnotation(roiUid)?.metadata?.referencedImageId;
    const i = refId ? imageIdsRef.current.indexOf(refId) : -1;
    return i >= 0 ? i : undefined;
  };

  /**
   * ROI をクリップボードへ取る（複数可）。取れた件数を返す。
   *
   * <p>貼ったときの並びは、コピー元の位置関係（面内の相対位置・スライス間の枚数差）をそのまま写す
   * （`roiClipboard.retargetEntries` / `pasteRoisInto`）。宛先の患者・タイルが混ざっていないかの検査は、
   * 全タイルを知っている呼び出し側（Viewer2DScreen）が先に済ませる。
   */
  const copyRois = (roiUids: string[]): number =>
    copyRoisToClipboard(roiUids, roiContextRef.current?.patientKey, stackIndexOfRoi);

  /** 指定の 1 件、省略なら**選択中のうちこのタイルの ROI すべて**。取れたら true。 */
  const copyRoi = (roiUid?: string): boolean => {
    const uids = roiUid
      ? [roiUid]
      : (csAnnotation.selection.getAnnotationsSelected() ?? []).filter((u) => stackIndexOfRoi(u) !== undefined);
    return uids.length > 0 && copyRois(uids) > 0;
  };

  const ownsRoi = (roiUid: string): boolean => {
    const refId = (csAnnotation.state as { getAnnotation(uid: string): { metadata?: { referencedImageId?: string } } | undefined })
      .getAnnotation(roiUid)?.metadata?.referencedImageId;
    return ownsImage(imageIdsRef.current, refId);
  };

  /** 貼り付け/複製で共通の宛先情報。現在表示中のスライスへ置く。 */
  const pasteContext = (sliceIndex: number = indexRef.current) => {
    const v = vp();
    const imageId = imageIdsRef.current[sliceIndex];
    if (!v || !imageId) return null;
    const ctx = getViewerContext(viewportIdRef.current);
    return {
      imageId,
      viewport: v as unknown as PasteContext["viewport"],
      sliceIndex,
      patientKey: roiContextRef.current?.patientKey ?? "",
      seriesLabel: roiContextRef.current?.seriesLabel,
      // 🔴 貼り付け先スライスの **local** scope。global(z:"all") を引き継がない。
      scope: ctx
        ? { ...scopeBaseOf(ctx), z: sliceIndex, c: ctx.c }
        : undefined,
      labelFor: (label: string | undefined, tool: string) => `${label || tool} ${t("roi.copySuffix")}`,
    };
  };

  /** 貼り付け後の後始末（描画・選択・保存予約・「どこへ行ったか」の通知）。 */
  const afterPaste = (uids: string[], imageId: string): void => {
    try {
      csToolsUtilities.triggerAnnotationRenderForViewportIds([viewportIdRef.current]);
    } catch {
      /* 破棄途中は無視 */
    }
    // 貼ったものを選択状態にする（そのまま続けて動かしたり、コピーし直したりできる）。
    uids.forEach((u, i) => selectRoi(u, i === 0));
    // 一覧から複製したときは「今どのスライスを見ているか」が視野の外にあるので、
    // 複製先を必ず見せる（押したのに何も起きていないように見えるのを防ぐ）。
    emitRoiReveal({
      sopInstanceUid: sopFromImageId(imageId) ?? "",
      frame: frameOfImageId(imageId),
      seriesUid: roiContextRef.current?.seriesUid,
    });
    // ANNOTATION_ADDED は飛ぶが、保存の取りこぼしを過去に踏んでいるので明示的に予約する。
    const pk = roiContextRef.current?.patientKey;
    if (pk) scheduleRoiSave(pk);
  };

  /**
   * ThickSlab 中は貼り付けを許さない（新規作成と同じ理由）。
   * 合成スライスは単一の実スライス(SOP)に一意対応せず、置いた ROI を安全に保存できない。
   */
  const roiEditBlocked = (): boolean => {
    const blockKind = annotationBlockKind();
    if (!blockKind) return false;
    emitToast(t(`series.${blockKind}.roiBlocked`));
    return true;
  };

  /**
   * クリップボードの ROI を現在表示中のスライスへ貼る。作った UID を返す。
   *
   * <p>🔴 **失敗を黙って落とさない。** 「押したのに何も起きない」は、この機能で最も質の悪い
   * 出方（利用者は押せていないのかコピーできていないのか判断できない）。
   */
  const pasteRoi = (): string[] => {
    if (!hasClipboardRoi()) return [];
    if (roiEditBlocked()) return []; // 理由は roiEditBlocked が出す
    const ctx = pasteContext();
    // 基準（コピーした ROI のうち最も若いスライス）を現在のスライスに置き、枚数の差を保って他を置く。
    const res = ctx
      ? pasteRoisInto((offset) => {
          const i = indexRef.current + offset;
          return i >= 0 && i < imageIdsRef.current.length ? pasteContext(i) : null;
        })
      : null;
    if (!res?.uids.length || !ctx) {
      emitToast(t(res?.reason === "outOfImage" ? "roi.paste.outOfImage" : "roi.paste.failed"));
      return [];
    }
    afterPaste(res.uids, ctx.imageId);
    if (res.skipped > 0) emitToast(t("roi.paste.partial", { n: res.uids.length, m: res.skipped }));
    else if (res.uids.length > 1) emitToast(t("roi.paste.doneN", { n: res.uids.length }));
    return res.uids;
  };

  /**
   * 選択した面 ROI の間のスライスへ、形状補間した閉じた ROI（フリーハンド）を作る。
   * キーの ROI は変えない。既に ROI があるスライスは上書きも追加もしない。補間は形の推定で測定ではないので、通知でそう伝える。
   */
  const interpolateRois = (roiUids: string[]): InterpolateRoisResult => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    type Any = any;
    const blockKind = annotationBlockKind();
    if (blockKind) {
      emitToast(t(`series.${blockKind}.roiBlocked`));
      return { ok: false, reason: blockKind === "reformat" ? "reformat" : "thick-slab" };
    }
    const ids = imageIdsRef.current;
    const state = csAnnotation.state as unknown as { getAnnotation(uid: string): Any; getAllAnnotations(): Any[] };
    if (!ids.length) return { ok: false, reason: "no-image" };
    const grid = imageGridOf(ids[0]);
    const cols = grid.cols, rows = grid.rows;
    if (!cols || !rows) return { ok: false, reason: "no-image" };
    // キー: このタイルのスタック上の面 ROI で、画素に塗れるもの
    const keys: InterpKey[] = [];
    const masks = new Map<string, Uint8Array>();
    const annOf = new Map<string, Any>();
    for (const uid of roiUids) {
      const ann = state.getAnnotation(uid);
      const refId = ann?.metadata?.referencedImageId as string | undefined;
      const si = refId ? ids.indexOf(refId) : -1;
      if (si < 0 || !isAreaRoi(ann?.metadata?.toolName)) continue;
      const m = rasterizeRoi(ann, cols, rows, refId!);
      if (!m) continue;
      keys.push({ id: uid, sliceIndex: si });
      masks.set(uid, m);
      annOf.set(uid, ann);
    }
    if (keys.length === 0) { emitToast(t("roi.interp.noKeys")); return { ok: false, reason: "no-keys" }; }
    if (keys.length < 2) { emitToast(t("roi.interp.needTwo")); return { ok: false, reason: "need-two" }; }
    // 各スライスの法線方向の位置（mm）。t は番号ではなくこの距離の比で決める（間隔が不均一でも正しい）。
    const planeOf = (id: string) => metaData.get("imagePlaneModule", id) as
      | { imagePositionPatient?: number[]; rowCosines?: number[]; columnCosines?: number[] } | undefined;
    const p0 = planeOf(ids[0]);
    const rc = p0?.rowCosines, cc = p0?.columnCosines;
    if (!rc || !cc || rc.length < 3 || cc.length < 3) { emitToast(t("roi.interp.noGeometry")); return { ok: false, reason: "no-geometry" }; }
    const nrm = [rc[1] * cc[2] - rc[2] * cc[1], rc[2] * cc[0] - rc[0] * cc[2], rc[0] * cc[1] - rc[1] * cc[0]];
    const sliceZ = ids.map((id) => {
      const o = planeOf(id)?.imagePositionPatient;
      return o && o.length >= 3 ? o[0] * nrm[0] + o[1] * nrm[1] + o[2] * nrm[2] : NaN;
    });
    // 既に面 ROI があるスライス（キー以外）
    const occupied = new Set<number>();
    for (const a of state.getAllAnnotations()) {
      const si = ids.indexOf(a?.metadata?.referencedImageId);
      if (si >= 0 && isAreaRoi(a?.metadata?.toolName)) occupied.add(si);
    }
    const plan = planInterpolation(keys, sliceZ, (s) => occupied.has(s));
    if (plan.targets.length === 0 && plan.skippedExisting === 0) {
      emitToast(t(plan.duplicateSlices.length ? "roi.interp.duplicate" : "roi.interp.nothingBetween"));
      return { ok: true, created: 0, skippedExisting: 0, empty: 0, holes: 0, duplicateSlices: plan.duplicateSlices.length, failed: 0 };
    }
    const groupId = (utilities as unknown as { uuidv4: () => string }).uuidv4();
    const firstLabel = getRoiMaskMeta(plan.targets[0]?.a.id ?? keys[0].id)?.label
      || (annOf.get(keys[0].id)?.metadata?.toolName as string);
    const label = `${firstLabel} ${t("roi.interp.suffix")}`;
    const created: string[] = [];
    let empty = 0, holes = 0, failed = 0, firstImageId: string | undefined;
    for (const tg of plan.targets) {
      const shape = interpolateShape(masks.get(tg.a.id)!, masks.get(tg.b.id)!, cols, rows, tg.t);
      holes += shape.holes;
      if (shape.contours.length === 0) { empty++; continue; }
      const ctx = pasteContext(tg.sliceIndex);
      if (!ctx) { failed++; continue; }
      for (const contour of shape.contours) {
        const entry: RoiClipboardEntry = {
          tool: CONTOUR_TOOL_NAMES.freehand,
          pointsPx: [],
          polylinePx: contour,
          isOpenContour: false,
          label,
          custom: { interpolated: "true" },
          source: imageGridOf(ctx.imageId),
        };
        // pasteContext の labelFor は貼り付け用で「(コピー)」を足す。
        const r = placeMoved(entry, { ...ctx, labelFor: () => label });
        if (r.uid) {
          created.push(r.uid);
          setRoiMaskMeta(r.uid, { groupId, groupName: label });
          firstImageId ??= ctx.imageId;
        } else failed++;
      }
    }
    if (created.length && firstImageId) afterPaste(created, firstImageId);
    const res: InterpolateRoisResult = {
      ok: true, created: created.length, skippedExisting: plan.skippedExisting, empty, holes,
      duplicateSlices: plan.duplicateSlices.length, failed,
    };
    // 結果の通知。作った数に加え、作らなかった理由（既存・空・穴・同じスライスに複数）を必ず出す（黙って減らさない）
    const notes: string[] = [];
    if (res.skippedExisting) notes.push(t("roi.interp.note.existing", { n: res.skippedExisting }));
    if (res.empty) notes.push(t("roi.interp.note.empty", { n: res.empty }));
    if (res.holes) notes.push(t("roi.interp.note.holes", { n: res.holes }));
    if (res.duplicateSlices) notes.push(t("roi.interp.note.duplicate", { n: res.duplicateSlices }));
    if (res.failed) notes.push(t("roi.interp.note.failed", { n: res.failed }));
    emitToast(`${t("roi.interp.done", { n: res.created })}${notes.length ? `（${notes.join(" / ")}）` : ""} ${t("roi.interp.estimate")}`);
    return res;
  };

  const getMaskReplaceContext = (operands: ReadonlyArray<RoiOperand>): MaskReplaceContextResult => {
    const ids = imageIdsRef.current;
    const ctx = roiContextRef.current;
    const here = operands.some((o) => {
      if (o.kind === "painted") return readMask(o.maskId)?.sourceIds.some((id) => ids.includes(id)) ?? false;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const ref = (csAnnotation.state as any).getAnnotation(o.uid)?.metadata?.referencedImageId as string | undefined;
      return !!ref && ids.includes(ref);
    });
    const blocked = annotationBlockKind();
    if (blocked) return { ok: false, reason: blocked };
    if (!here || !ctx) return { ok: false, reason: "not-here" };
    const first = ids.find((id) => sopFromImageId(id)) ?? ids[0];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const series = (metaData.get("generalSeriesModule", first) ?? {}) as any;
    return {
      ok: true,
      context: {
        studyUid: ctx.studyUid,
        seriesUid: ctx.seriesUid,
        seriesDescription: (dataSetOf(first) ? readDicomString(dataSetOf(first), "0008103e") : null) ?? "",
        modality: String(series.modality ?? dataSetOf(first)?.string?.("x00080060") ?? ""),
        imageIds: [...ids],
      },
    };
  };

  const maskToContours = (maskId: string, segIndex: number | undefined, name: string, by?: { pluginId: string }): MaskToContoursResult => {
    const ids = imageIdsRef.current;
    const mask = readMask(maskId);
    const here = mask
      ? mask.sourceIds
          .map((source, i) => ({ labelmapId: mask.labelmapIds[i], sliceIndex: ids.indexOf(source) }))
          .filter((s) => s.sliceIndex >= 0)
          .sort((a, b) => a.sliceIndex - b.sliceIndex)
      : [];
    if (!here.length) return { ok: false, reason: "not-here" };
    const blockKind = annotationBlockKind();
    if (blockKind) {
      emitToast(t(`series.${blockKind}.roiBlocked`));
      return { ok: false, reason: blockKind === "reformat" ? "reformat" : "thick-slab" };
    }
    const groupId = (utilities as unknown as { uuidv4: () => string }).uuidv4();
    const label = `${name} ${t("roi.toContour.suffix")}`;
    const created: { uid: string; sliceIndex: number; imageId: string }[] = [];
    let holes = 0, failed = 0, slices = 0, filled = 0;
    for (const { labelmapId, sliceIndex } of here) {
      const vm = (cache.getImage(labelmapId) as { voxelManager?: { getScalarDataLength(): number; getAtIndex(i: number): number } } | undefined)?.voxelManager;
      const ctx = pasteContext(sliceIndex);
      if (!vm || !ctx) { failed++; continue; }
      const source = imageGridOf(ctx.imageId);
      const fg = new Uint8Array(vm.getScalarDataLength());
      let any = false;
      for (let i = 0; i < fg.length; i++) {
        if (isSegmentForeground(vm.getAtIndex(i), segIndex)) { fg[i] = 1; any = true; }
      }
      if (!any) continue;
      filled++;
      if (!source.cols || !source.rows) { failed++; continue; }
      const shape = contoursOfMask(fg, source.cols, source.rows);
      holes += shape.holes;
      let placed = false;
      for (const contour of shape.contours) {
        const r = placeMoved(
          { tool: CONTOUR_TOOL_NAMES.freehand, pointsPx: [], polylinePx: contour, isOpenContour: false, label, source },
          { ...ctx, labelFor: () => label },
        );
        if (r.uid) {
          created.push({ uid: r.uid, sliceIndex, imageId: ctx.imageId });
          // by があれば出自の印を付ける（`removeCreatedRoi` で、作ったものだけ取り消せる）。
          setRoiMaskMeta(r.uid, { groupId, groupName: label, ...(by ? { custom: buildCreatedRoiMeta(by.pluginId, undefined) } : {}) });
          placed = true;
        } else failed++;
      }
      if (placed) slices++;
    }
    if (!filled && !failed) {
      emitToast(t("roi.toContour.empty"));
      return { ok: false, reason: "empty" };
    }
    // 見ているスライスに輪郭があれば、そこから動かさない。
    const show = created.find((c) => c.sliceIndex === indexRef.current) ?? created[0];
    if (show) afterPaste(created.map((c) => c.uid), show.imageId);
    const notes: string[] = [];
    if (holes) notes.push(t("roi.toContour.note.holes", { n: holes }));
    if (failed) notes.push(t("roi.toContour.note.failed", { n: failed }));
    emitToast(`${t("roi.toContour.done", { n: created.length })}${notes.length ? `（${notes.join(" / ")}）` : ""}`);
    return { ok: true, created: created.length, slices, holes, failed, uids: created.map((c) => c.uid) };
  };

  const listPaintedRois = (): PaintedRoiInfo[] => {
    const ids = imageIdsRef.current;
    const kind = annotationBlockKind();
    const blocked = kind ? (kind === "reformat" ? "reformat" : "thick-slab") : null;
    const segments = listSegments();
    return segments.map(({ segmentationId, segmentIndex }) => {
      const mask = readMask(segmentationId);
      let slices = 0;
      mask?.sourceIds.forEach((source, i) => {
        if (!ids.includes(source)) return;
        const vm = (cache.getImage(mask.labelmapIds[i]) as { voxelManager?: { getScalarDataLength(): number; getAtIndex(j: number): number } } | undefined)?.voxelManager;
        if (!vm) return;
        const n = vm.getScalarDataLength();
        for (let j = 0; j < n; j++) {
          if (isSegmentForeground(vm.getAtIndex(j), segmentIndex)) { slices++; break; }
        }
      });
      const single = segments.filter((s) => s.segmentationId === segmentationId).length === 1;
      const csLabel = (csSeg.state.getSegmentation(segmentationId) as { label?: string } | undefined)?.label;
      return {
        maskId: segmentationId,
        segIndex: segmentIndex,
        name: paintedRowName(getRoiMaskMeta(segmentationId), csLabel || segmentationId, segmentIndex, single),
        slices,
        visible: getSegmentVisible(segmentationId, segmentIndex),
        blocked,
        time: phaseTimeOf(segmentationId, mask?.sourceIds[0]),
      };
    });
  };

  /** ROI を患者座標のまま読む（別シリーズへ写す元）。 */
  const getRoiWorldEntry = (roiUid: string): RoiWorldEntry | null =>
    readRoiWorldEntry(roiUid, roiContextRef.current?.patientKey);

  /**
   * 別シリーズの ROI を、このシリーズの**最も近いスライス**へ患者座標で置く。写せなければ何も作らず理由を返す。
   * 置く直前までの判断は純関数 `transferEntryToStack`。ここは宛先の幾何を読んで、置いて、後始末をするだけ。
   */
  /** このタイルのスタックの幾何で、患者座標の ROI をどのスライスに置くかを決める（純関数 `transferEntryToStack`）。 */
  const transferToThisStack = (entry: RoiWorldEntry) => {
    const ids = imageIdsRef.current;
    const planes = ids.map((id) => metaData.get("imagePlaneModule", id) as Parameters<typeof planeHasGeometry>[0] & { frameOfReferenceUID?: string; rowCosines?: number[]; columnCosines?: number[] });
    const ipps = planes.map((pl) => (planeHasGeometry(pl) ? ([pl!.imagePositionPatient![0], pl!.imagePositionPatient![1], pl!.imagePositionPatient![2]] as [number, number, number]) : null));
    const firstGeo = planes.find((pl) => planeHasGeometry(pl));
    let normal: [number, number, number] | null = null;
    if (firstGeo) {
      const rc = firstGeo.rowCosines as number[];
      const cc = firstGeo.columnCosines as number[];
      const n = [rc[1] * cc[2] - rc[2] * cc[1], rc[2] * cc[0] - rc[0] * cc[2], rc[0] * cc[1] - rc[1] * cc[0]];
      const len = Math.hypot(n[0], n[1], n[2]);
      if (len > 0) normal = [n[0] / len, n[1] / len, n[2] / len];
    }
    const forUid = planes.map((pl) => pl?.frameOfReferenceUID).find((u) => typeof u === "string" && u) ?? null;
    return transferEntryToStack(entry, {
      imageIds: ids,
      ipps,
      normal,
      frameOfReferenceUid: forUid,
      toPx: (imageId, w) => {
        try {
          return worldToImageCoords(imageId, w as unknown as Types.Point3) as [number, number];
        } catch {
          return null;
        }
      },
    });
  };

  const placeRoiByWorld = (entry: RoiWorldEntry): PlaceRoiByWorldResult => {
    if (annotationBlockKind()) return { ok: false, reason: "blocked" }; // 理由はつなぎ役（画面）が出す
    if (!vp()) return { ok: false, reason: "noViewport" };
    const r = transferToThisStack(entry);
    if (!r.ok) return { ok: false, reason: r.reason };
    const ctx = pasteContext(r.sliceIndex);
    // 同一患者のタイルへ写すので、説明・custom も持ち越す。ラベルには「写し」を付ける（元と区別できるように）。
    const res = ctx ? placeMoved(r.entry, { ...ctx, labelFor: (label, tool) => `${label || tool} ${t("roi.transfer.suffix")}` }) : null;
    if (!res?.uid || !ctx) return { ok: false, reason: "unmappable" };
    afterPaste([res.uid], ctx.imageId);
    return { ok: true, uid: res.uid, sliceIndex: r.sliceIndex, sliceCount: imageIdsRef.current.length, distMm: r.distMm };
  };

  const placePointRoiAtWorld: ViewerCommands["placePointRoiAtWorld"] = (target, lps) => {
    const here = getViewerContext(viewportIdRef.current);
    if (!here || here.seriesUid !== target.seriesUid || here.c !== target.c || here.t !== target.t || roiContextRef.current?.patientKey !== target.patientKey) {
      return { ok: false, reason: "series-not-open" };
    }
    if (annotationBlockKind()) return { ok: false, reason: "blocked" };
    if (!vp()) return { ok: false, reason: "failed" };
    const r = transferToThisStack({ tool: POINT_ROI_TOOL_NAME, pointsWorld: [lps], polylineWorld: [], frameOfReferenceUid: target.forUid, hasGeometry: true, isLocked: false });
    if (!r.ok) return { ok: false, reason: r.reason === "outOfRange" || r.reason === "forMismatch" ? r.reason : "failed" };
    const ctx = pasteContext(r.sliceIndex);
    if (!ctx) return { ok: false, reason: "failed" };
    // 名前は 2D で打った点と同じ数え方（このスタックの点の続き番号）。
    const mine = new Set(imageIdsRef.current);
    const label = nextPointName(
      (csAnnotation.state.getAllAnnotations() as Array<{ annotationUID?: string; metadata?: { toolName?: string; referencedImageId?: string } }>)
        .filter((a) => a.metadata?.toolName === POINT_ROI_TOOL_NAME && !!a.metadata.referencedImageId && mine.has(a.metadata.referencedImageId))
        .map((a) => getRoiMaskMeta(a.annotationUID ?? "")?.label),
    );
    const res = placeMoved(r.entry, { ...ctx, labelFor: () => label }, [lps]);
    if (!res.uid) return { ok: false, reason: "failed" };
    afterPaste([res.uid], ctx.imageId);
    return { ok: true, uid: res.uid, label };
  };

  /** ROI をその場で複製する（クリップボードの中身を壊さない）。 */
  const duplicateRoi = (roiUid: string): string | null => {
    if (roiEditBlocked()) return null;
    const ctx = pasteContext();
    const res = ctx ? duplicateRoiEntry(roiUid, ctx) : null;
    if (!res?.uid || !ctx) {
      emitToast(t(res?.reason === "outOfImage" ? "roi.paste.outOfImage" : "roi.paste.failed"));
      return null;
    }
    afterPaste([res.uid], ctx.imageId);
    return res.uid;
  };

  /**
   * プラグインが ROI（楕円・矩形）を、現在表示中のスライスへ作る。
   * ハンドルの組み立ては純関数 `buildRoiHandles`（患者座標 LPS の中心・表示の軸に沿った mm の半径）。置く処理は
   * 復元・複製・「計測→ROI」と同じ `addSavedRoiToViewport` と後始末（`afterPaste`）に渡す（新しい幾何・登録の経路を作らない）。
   * 🔴 作った ROI には出自の印を付ける（`removeCreatedRoi` が、そのプラグインの作った ROI だけを消せるようにするため）。
   */
  const createRoi: ViewerCommands["createRoi"] = (req, by) => {
    if (!isValidShowStats(req?.showStats)) return { ok: false, reason: "bad-request" };
    const blockKind = annotationBlockKind();
    if (blockKind) return { ok: false, reason: blockKind === "reformat" ? "reformat" : "thick-slab" };
    const v = vp();
    const ctx = pasteContext();
    if (!v || !ctx) return { ok: false, reason: "no-image" };
    const cam = v.getCamera();
    const ipp = (id: string | undefined): number[] | undefined => {
      const p = id ? (metaData.get("imagePlaneModule", id) as { imagePositionPatient?: number[] } | undefined)?.imagePositionPatient : undefined;
      return Array.isArray(p) ? p : undefined;
    };
    const ids = imageIdsRef.current;
    const i = indexRef.current;
    const plane = metaData.get("imagePlaneModule", ctx.imageId) as
      | { rows?: number; columns?: number; rowPixelSpacing?: number; columnPixelSpacing?: number; sliceThickness?: number }
      | undefined;
    const tol = sliceToleranceFromStack(ipp(ids[i]), ipp(ids[i + 1] ?? ids[i - 1]), plane?.sliceThickness ?? plane?.columnPixelSpacing ?? null);
    const maxExtent = maxExtentFromImage(plane?.rows, plane?.columns, plane?.rowPixelSpacing, plane?.columnPixelSpacing);
    if (tol === null || maxExtent === null || !cam.focalPoint || !cam.viewPlaneNormal) return { ok: false, reason: "no-geometry" };
    let creq = req;
    const contour = isContourCreateTool(req.tool);
    if (contour && req.verticesView !== undefined) {
      // 割合 → LPS（表示の見たまま）。他の頂点指定との併用は bad-request
      const vv = req.verticesView;
      const canvas = v.getCanvas();
      if (req.verticesLps !== undefined || req.verticesPx !== undefined || !Array.isArray(vv) || !canvas.clientWidth || !canvas.clientHeight) return { ok: false, reason: "bad-request" };
      const lps: [number, number, number][] = [];
      for (const p of vv) {
        if (!Array.isArray(p) || p.length !== 2 || !p.every((n) => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 1)) return { ok: false, reason: "bad-request" };
        const w = v.canvasToWorld([p[0] * canvas.clientWidth, p[1] * canvas.clientHeight] as Types.Point2);
        if (!w || !w.every((n) => Number.isFinite(n))) return { ok: false, reason: "no-geometry" };
        lps.push([w[0], w[1], w[2]]);
      }
      creq = { tool: req.tool, label: req.label, verticesLps: lps };
    } else if (req.centerView !== undefined) {
      const cv = req.centerView;
      const canvas = v.getCanvas();
      if (req.centerLps !== undefined || req.centerPx !== undefined || !Array.isArray(cv) || cv.length !== 2 || !cv.every((n) => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 1) || !canvas.clientWidth || !canvas.clientHeight) {
        return { ok: false, reason: "bad-request" };
      }
      const w = v.canvasToWorld([cv[0] * canvas.clientWidth, cv[1] * canvas.clientHeight] as Types.Point2);
      if (!w || !w.every((n) => Number.isFinite(n))) return { ok: false, reason: "no-geometry" };
      creq = { tool: req.tool, radiiMm: req.radiiMm, label: req.label, centerLps: [w[0], w[1], w[2]] };
    }
    const geom: RoiCreateGeometry = {
      worldToCanvas: (p) => {
        const c = v.worldToCanvas(p as Types.Point3);
        return c && Number.isFinite(c[0]) && Number.isFinite(c[1]) ? [c[0], c[1]] : null;
      },
      canvasToWorld: (c) => {
        const w = v.canvasToWorld(c as Types.Point2);
        return w && w.every((n) => Number.isFinite(n)) ? [w[0], w[1], w[2]] : null;
      },
      focalPoint: Array.from(cam.focalPoint),
      viewPlaneNormal: Array.from(cam.viewPlaneNormal),
      pixelToWorld: makePixelToWorld(ctx.imageId),
      sliceToleranceMm: tol,
      maxExtentMm: maxExtent,
    };
    const handles = contour ? buildContourVertices(creq, geom) : isBidirectionalCreateTool(req.tool) ? buildBidirectionalHandles(creq, geom) : buildRoiHandles(creq, geom);
    if (!handles.ok) return handles;
    // 一時シリーズ（プラグインが計算した値の画像）は保管庫に SOP を持たない。ROI は保存しない（roiRestore の guard）ので、
    // provider が割り当てた合成 SOP UID をそのまま使う。
    const sop = sopFromImageId(ctx.imageId) ?? (parsePluginVolumeImageId(ctx.imageId)
      ? ((metaData.get("sopCommonModule", ctx.imageId) as { sopInstanceUID?: string } | undefined)?.sopInstanceUID ?? null)
      : null);
    if (!sop) return { ok: false, reason: "failed" };
    const uid = (utilities as unknown as { uuidv4: () => string }).uuidv4();
    const frame = frameOfImageId(ctx.imageId);
    const label = typeof req.label === "string" && req.label.trim() ? req.label.replace(/\s+/g, " ").trim().slice(0, 60) : by.pluginName.slice(0, 60);
    const saved: SavedRoi = {
      roiUid: uid,
      tool: req.tool,
      sopInstanceUid: sop,
      points: handles.points,
      label,
      custom: buildCreatedRoiMeta(by.pluginId, req.showStats),
    };
    // 輪郭系・点は本体の手描き（点 ROI は Probe の変換）と同じツール名・保存形にする（復元・統計・ROI マネージャが同じ経路で扱う）
    if (req.tool === "PointROI") {
      saved.tool = POINT_ROI_TOOL_NAME;
    } else if (req.tool === "PolygonROI") {
      saved.tool = CONTOUR_TOOL_NAMES.polygon;
      saved.splineType = SPLINE_TYPE_LINEAR;
      saved.isOpenContour = false;
    } else if (req.tool === "FreehandROI") {
      saved.tool = CONTOUR_TOOL_NAMES.freehand;
      saved.polyline = handles.points;
      saved.points = [handles.points[0], handles.points[handles.points.length - 1]];
      saved.isOpenContour = false;
    }
    if (frame !== null) saved.frame = frame;
    if (ctx.scope) {
      saved.scope = ctx.scope;
      saved.origin = ctx.scope;
      if (ctx.scope.studyUid) saved.studyUid = ctx.scope.studyUid;
      if (ctx.scope.seriesUid) saved.seriesUid = ctx.scope.seriesUid;
      if (typeof ctx.scope.c === "number") saved.c = ctx.scope.c;
      if (typeof ctx.scope.t === "number") saved.t = ctx.scope.t;
    }
    if (!addSavedRoiToViewport(saved, ctx.imageId, ctx.viewport, { sliceIndex: ctx.sliceIndex, patientKey: ctx.patientKey, seriesLabel: ctx.seriesLabel })) {
      return { ok: false, reason: "failed" };
    }
    afterPaste([uid], ctx.imageId);
    return { ok: true, roiUid: uid, centerLps: handles.centerLps };
  };

  /**
   * プラグインの提案（患者座標の輪郭）を、乗っているスライスへ置く。置けないものは理由を返し、ほかは置く。
   * 出所と採否の印を付ける（`roiProposal.ts`）。利用者が採用するまで DICOM へ書き出さない。
   */
  const proposeRois: ViewerCommands["proposeRois"] = (rois, by) => {
    if (!Array.isArray(rois) || !rois.length || rois.length > MAX_PROPOSALS) return { ok: false, error: "bad-request" };
    const blockKind = annotationBlockKind();
    if (blockKind) return { ok: false, error: blockKind === "reformat" ? "reformat" : "thick-slab" };
    const ids = imageIdsRef.current;
    if (!vp() || !ids.length) return { ok: false, error: "no-image" };
    type Plane = { imagePositionPatient?: number[]; rowCosines?: number[]; columnCosines?: number[]; sliceThickness?: number; columnPixelSpacing?: number };
    const raw = ids.map((id) => metaData.get("imagePlaneModule", id) as Plane | undefined);
    const planes: ProposalSlicePlane[] = [];
    const indexOfPlane: number[] = [];
    raw.forEach((p, i) => {
      if (!planeHasGeometry(p as Parameters<typeof planeHasGeometry>[0]) || !p?.rowCosines || !p.columnCosines) return;
      const r = p.rowCosines;
      const c = p.columnCosines;
      const n = [r[1] * c[2] - r[2] * c[1], r[2] * c[0] - r[0] * c[2], r[0] * c[1] - r[1] * c[0]];
      const length = Math.hypot(n[0], n[1], n[2]);
      const half = sliceToleranceFromStack(p.imagePositionPatient, raw[i + 1]?.imagePositionPatient ?? raw[i - 1]?.imagePositionPatient, p.sliceThickness ?? p.columnPixelSpacing ?? null);
      if (!(length > 0) || half === null) return;
      planes.push({
        ipp: [...p.imagePositionPatient!] as LpsPoint,
        normal: [n[0] / length, n[1] / length, n[2] / length],
        rowCos: [r[0], r[1], r[2]],
        colCos: [c[0], c[1], c[2]],
        halfSpacingMm: half,
      });
      indexOfPlane.push(i);
    });
    if (!planes.length) return { ok: false, error: "no-geometry" };
    const roiUids: (string | null)[] = [];
    const rejected: { index: number; reason: string }[] = [];
    let patient: string | undefined;
    rois.forEach((proposal, index) => {
      const reject = (reason: string) => {
        roiUids.push(null);
        rejected.push({ index, reason });
      };
      const plan = planProposal(proposal, planes);
      if (!plan.ok) return reject(plan.reason);
      const sliceIndex = indexOfPlane[plan.sliceIndex];
      const ctx = pasteContext(sliceIndex);
      const sop = ctx ? sopFromImageId(ctx.imageId) : null;
      if (!ctx || !sop) return reject("failed");
      const uid = (utilities as unknown as { uuidv4: () => string }).uuidv4();
      const label = typeof proposal.label === "string" && proposal.label.trim() ? proposal.label.replace(/\s+/g, " ").trim().slice(0, 60) : by.pluginName.slice(0, 60);
      const saved: SavedRoi = { roiUid: uid, tool: CONTOUR_TOOL_NAMES.polygon, sopInstanceUid: sop, points: plan.points, label };
      if (proposal.kind === "point") {
        saved.tool = POINT_ROI_TOOL_NAME;
      } else if (proposal.kind === "closedPolygon" || proposal.kind === "closedSpline") {
        saved.splineType = proposal.kind === "closedSpline" ? "CATMULLROM" : SPLINE_TYPE_LINEAR;
        saved.isOpenContour = false;
      } else {
        saved.tool = CONTOUR_TOOL_NAMES.freehand;
        saved.polyline = plan.points;
        saved.points = [plan.points[0], plan.points[plan.points.length - 1]];
        saved.isOpenContour = true;
      }
      saved.custom = proposalMeta(by, proposalShapeOf(saved.tool, saved.points, saved.polyline));
      const frame = frameOfImageId(ctx.imageId);
      if (frame !== null) saved.frame = frame;
      if (ctx.scope) {
        saved.scope = ctx.scope;
        saved.origin = ctx.scope;
        if (ctx.scope.studyUid) saved.studyUid = ctx.scope.studyUid;
        if (ctx.scope.seriesUid) saved.seriesUid = ctx.scope.seriesUid;
        if (typeof ctx.scope.c === "number") saved.c = ctx.scope.c;
        if (typeof ctx.scope.t === "number") saved.t = ctx.scope.t;
      }
      if (!addSavedRoiToViewport(saved, ctx.imageId, ctx.viewport, { sliceIndex, patientKey: ctx.patientKey, seriesLabel: ctx.seriesLabel })) return reject("failed");
      patient = ctx.patientKey;
      roiUids.push(uid);
    });
    vp()?.render();
    if (patient) scheduleRoiSave(patient);
    return { ok: true, roiUids, rejected };
  };

  /** そのプラグインの提案のうち、採用も修正もされていないものを消す。消した数。 */
  const withdrawRoiProposals: ViewerCommands["withdrawRoiProposals"] = (roiUids, pluginId) => {
    if (!Array.isArray(roiUids)) return 0;
    let removed = 0;
    for (const uid of roiUids) {
      if (typeof uid !== "string" || !csAnnotation.state.getAnnotation(uid)) continue;
      if (!canWithdraw(getRoiMaskMeta(uid)?.custom, pluginId) || isRoiLocked(uid)) continue;
      csAnnotation.state.removeAnnotation(uid);
      deleteRoiMaskMeta(uid);
      removed++;
    }
    if (removed) {
      vp()?.render();
      const pk = roiContextRef.current?.patientKey;
      if (pk) scheduleRoiSave(pk);
    }
    return removed;
  };

  /** そのプラグインが `createRoi` で作った ROI だけを消す。 */
  const removeCreatedRoi: ViewerCommands["removeCreatedRoi"] = (roiUid, pluginId) => {
    if (typeof roiUid !== "string" || !csAnnotation.state.getAnnotation(roiUid)) return false;
    if (pickPluginMeta(getRoiMaskMeta(roiUid)?.custom, pluginId).created !== "1") return false;
    if (isRoiLocked(roiUid)) return false;
    try {
      csAnnotation.state.removeAnnotation(roiUid);
    } catch {
      return false;
    }
    deleteRoiMaskMeta(roiUid);
    vp()?.render();
    const pk = roiContextRef.current?.patientKey;
    if (pk) scheduleRoiSave(pk);
    return true;
  };

  /** そのプラグインが `showLabelVolume` で出した Mask だけを消す（出自が違う・ロック中は false）。 */
  const removeLabelVolume: ViewerCommands["removeLabelVolume"] = (segmentationId, pluginId) => {
    if (typeof segmentationId !== "string" || !isLabelVolumeOf(segmentationId, pluginId)) return false;
    if (isRoiLocked(segmentationId)) return false;
    try {
      csSeg.removeSegmentation(segmentationId);
    } catch {
      return false;
    }
    deleteRoiMaskMeta(segmentationId);
    forgetLabelVolume(segmentationId);
    vp()?.render();
    return true;
  };

  // 注釈を種別ごとに全消去する（ROI だけ / 計測だけ）。ロック中は残す。
  // 種別不明（矢印など）は ROI 側で消える——全消去で残り続けるものを作らない。
  const clearAnnotations = (scope: "roi" | "measure") => {
    const v = vp();
    try {
      // このタイルのシリーズのものだけ（そのシリーズの全スライス）。
      const stack = new Set(imageIdsRef.current);
      const series = new Set(imageIdsRef.current.map((id) => seriesUidOf(id)).filter(Boolean));
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const uids = (csAnnotation.state.getAllAnnotations() as any[])
        .filter((a) => {
          const ref = a?.metadata?.referencedImageId as string | undefined;
          return !!ref && (stack.has(ref) || series.has(seriesUidOf(ref)));
        })
        // テキスト注釈は ROI の全消去にも計測の全消去にも巻き込まない。
        .filter((a) => annotationRoiKind(a) !== "text")
        .filter((a) => (annotationRoiKind(a) === "measure") === (scope === "measure"))
        .map((a) => a?.annotationUID as string | undefined)
        .filter((u): u is string => !!u);
      const { removable, kept } = partitionByLock(uids);
      removeRois(removable, roiContextRef.current?.patientKey);
      if (kept.length) emitToast(t("roi.keptLocked", { n: kept.length }));
      if (v) v.render();
    } catch {
      /* ignore */
    }
    // 保存を**明示的に**予約する（以前の `removeAllAnnotations()` は個々の ANNOTATION_REMOVED を
    // 発火せず、全消去が保存されなかった。1 件ずつ消す今も、経路ごとの発火差に依存しない）。
    const pk = roiContextRef.current?.patientKey;
    if (pk) scheduleRoiSave(pk);
  };

  /** 計測を ROI に変える。失敗は理由つきでトーストに出し、null を返す。 */
  const convertMeasureToRoiCmd = (measureUid: string): string | null => {
    if (roiEditBlocked()) return null;
    const v = vp();
    if (!v) return null;
    const r = convertMeasureToRoi(measureUid, {
      viewport: v as unknown as Parameters<typeof convertMeasureToRoi>[1]["viewport"],
      imageIds: imageIdsRef.current,
      patientKey: roiContextRef.current?.patientKey ?? "",
      seriesLabel: roiContextRef.current?.seriesLabel,
    });
    if (!r.ok) {
      emitToast(t(`roi.toRoi.${r.reason}`));
      return null;
    }
    const imageId = (csAnnotation.state.getAnnotation(r.uid) as { metadata?: { referencedImageId?: string } } | undefined)
      ?.metadata?.referencedImageId;
    if (imageId) afterPaste([r.uid], imageId);
    return r.uid;
  };

  // H65: ラベルの volume を Mask として読み込む（格子は IPP で照合する。1 枚ずれていれば拒否）
  const importLabelVolumeCmd = async (req: ViewerLabelVolume, label: string): Promise<ViewerLabelVolumeResult> => {
    const vp = viewportRef.current;
    if (!vp) return { ok: false, error: "viewport is not ready" };
    const r = await importLabelVolume(vp, { ...req.grid, data: req.data, table: req.table }, label);
    return "error" in r ? { ok: false, error: r.error } : { ok: true, ...r };
  };

  const getLutRoiContext = (): LutRoi2dContext | null => {
    const ctx = roiContextRef.current;
    const currentImageId = imageIdsRef.current[indexRef.current];
    if (!ctx || compact || syncGroupId || !currentImageId) return null;
    return {
      imageIds: [...imageIdsRef.current],
      currentImageId,
      patientKey: ctx.patientKey,
      view: { seriesUid: ctx.seriesUid, c: ctx.c, t: ctx.t, phases: ctx.phases },
    };
  };

  // 画面メニュー/ツールバーからの一括コマンド。最新の実装を ref に保持し、登録は wrapper 経由で常に最新を呼ぶ。
  const commandsRef = useRef<ViewerCommands>({
    fit, reset, rotate90, flipH, flipV, invert: toggleInvert, applyLut, applyUserLut, getLutData, getUserLut, setWindowLevel, resetWindow, applyWlPreset, applyDicomWindow, setRangePick,
    applyPresentationState, getWindowState, getToneState, setToneChoice, getToneRender, getSuvContext, getTargetInfo, getViewState, getPixelData, showOverlay, clearOverlay,
    importLabelVolume: importLabelVolumeCmd,
    getSpatialCalibration, getXaState, getXaCine, getXaGeometry,
    getStackImageIds: () => [...imageIdsRef.current],
    getLutRoiContext: () => getLutRoiContext(),
    validateDerivedSeries, saveDerivedSeries, saveStructuredReport, saveEncapsulatedPdf, saveAngioReport, savePresentationState,
    publishAnalysisResult: publishPluginAnalysis,
    setActiveTool, setBrushSize, getBrushBounds, setWandTolerance,
    getRois, listSegments, loadSegmentMask, getRoiMeta, setRoiMeta, clearAnnotations, selectRoi, proposeRois, withdrawRoiProposals,
    copyRoi, copyRois, ownsRoi, pasteRoi, duplicateRoi, getRoiWorldEntry, placeRoiByWorld, placePointRoiAtWorld, interpolateRois, maskToContours, listPaintedRois, getMaskReplaceContext, convertMeasureToRoi: convertMeasureToRoiCmd, createRoi, removeCreatedRoi, removeLabelVolume,
    undo, redo,
  });
  commandsRef.current = {
    fit, reset, rotate90, flipH, flipV, invert: toggleInvert, applyLut, applyUserLut, getLutData, getUserLut, setWindowLevel, resetWindow, applyWlPreset, applyDicomWindow, setRangePick,
    applyPresentationState, getWindowState, getToneState, setToneChoice, getToneRender, getSuvContext, getTargetInfo, getViewState, getPixelData, showOverlay, clearOverlay,
    importLabelVolume: importLabelVolumeCmd,
    getSpatialCalibration, getXaState, getXaCine, getXaGeometry,
    // 重畳・派生シリーズ保存・貸したビューポートが**同じ並び**を見るための入口（H31）。
    getStackImageIds: () => [...imageIdsRef.current],
    getLutRoiContext: () => getLutRoiContext(),
    validateDerivedSeries, saveDerivedSeries, saveStructuredReport, saveEncapsulatedPdf, saveAngioReport, savePresentationState,
    publishAnalysisResult: publishPluginAnalysis,
    setActiveTool, setBrushSize, getBrushBounds, setWandTolerance,
    getRois, listSegments, loadSegmentMask, getRoiMeta, setRoiMeta, clearAnnotations, selectRoi, proposeRois, withdrawRoiProposals,
    copyRoi, copyRois, ownsRoi, pasteRoi, duplicateRoi, getRoiWorldEntry, placeRoiByWorld, placePointRoiAtWorld, interpolateRois, maskToContours, listPaintedRois, getMaskReplaceContext, convertMeasureToRoi: convertMeasureToRoiCmd, createRoi, removeCreatedRoi, removeLabelVolume,
    undo, redo,
  };
  useEffect(() => {
    if (!presentationGroup) return;
    return registerPresentationTarget(presentationGroup, {
      applyPresentationState: (d) => commandsRef.current.applyPresentationState(d),
      getToneState: () => commandsRef.current.getToneState(),
    });
  }, [presentationGroup]);
  useEffect(() => {
    if (!commandKey || compact || syncGroupId) return;
    return () => publishTileWindows(commandKey, null);
  }, [commandKey, compact, syncGroupId]);
  useEffect(() => {
    if (!commandKey || compact || syncGroupId) return;
    return registerViewerCommands(commandKey, {
      fit: () => commandsRef.current.fit(),
      reset: () => commandsRef.current.reset(),
      rotate90: () => commandsRef.current.rotate90(),
      flipH: () => commandsRef.current.flipH(),
      flipV: () => commandsRef.current.flipV(),
      invert: () => commandsRef.current.invert(),
      applyLut: (lut) => commandsRef.current.applyLut(lut),
      applyUserLut: (lut, range) => commandsRef.current.applyUserLut(lut, range),
      getUserLut: () => commandsRef.current.getUserLut(),
      getLutData: () => commandsRef.current.getLutData(),
      setWindowLevel: (c, w, origin) => commandsRef.current.setWindowLevel(c, w, origin),
      resetWindow: () => commandsRef.current.resetWindow(),
      applyWlPreset: (p) => commandsRef.current.applyWlPreset(p),
      applyDicomWindow: (i) => commandsRef.current.applyDicomWindow(i),
      setRangePick: (f) => commandsRef.current.setRangePick(f),
      getWindowState: () => commandsRef.current.getWindowState(),
      applyPresentationState: (d) => commandsRef.current.applyPresentationState(d),
      getToneState: () => commandsRef.current.getToneState(),
      setToneChoice: (c) => commandsRef.current.setToneChoice(c),
      getToneRender: () => commandsRef.current.getToneRender(),
      getSuvContext: () => commandsRef.current.getSuvContext(),
      getTargetInfo: () => commandsRef.current.getTargetInfo(),
      getViewState: () => commandsRef.current.getViewState(),
      // H35 / H36。**タイル登録側にも足す**（ここを忘れると、プラグインからだけ
      // 「メソッドが無い」状態になり、原因が本体側だと気付きにくい）。
      getSpatialCalibration: () => commandsRef.current.getSpatialCalibration(),
      getXaState: () => commandsRef.current.getXaState(),
      getXaCine: () => commandsRef.current.getXaCine(),
      getXaGeometry: () => commandsRef.current.getXaGeometry(),
      getPixelData: (o) => commandsRef.current.getPixelData(o),
      getStackImageIds: () => commandsRef.current.getStackImageIds(),
      getLutRoiContext: () => commandsRef.current.getLutRoiContext(),
      showOverlay: (o) => commandsRef.current.showOverlay(o),
      clearOverlay: () => commandsRef.current.clearOverlay(),
      importLabelVolume: (r, l) => commandsRef.current.importLabelVolume(r, l),
      validateDerivedSeries: (r) => commandsRef.current.validateDerivedSeries(r),
      saveDerivedSeries: (r, p) => commandsRef.current.saveDerivedSeries(r, p),
      saveStructuredReport: (r, p) => commandsRef.current.saveStructuredReport(r, p),
      saveEncapsulatedPdf: (r, p) => commandsRef.current.saveEncapsulatedPdf(r, p),
      saveAngioReport: (r, p) => commandsRef.current.saveAngioReport(r, p),
      savePresentationState: (r, p) => commandsRef.current.savePresentationState(r, p),
      publishAnalysisResult: (r, p) => commandsRef.current.publishAnalysisResult(r, p),
      setActiveTool: (n) => commandsRef.current.setActiveTool(n),
      setBrushSize: (s) => commandsRef.current.setBrushSize(s),
      getBrushBounds: () => commandsRef.current.getBrushBounds(),
      selectRoi: (u, ex) => commandsRef.current.selectRoi(u, ex),
      setWandTolerance: (v) => commandsRef.current.setWandTolerance(v),
      getRois: () => commandsRef.current.getRois(),
      listSegments: () => commandsRef.current.listSegments(),
      loadSegmentMask: (id, idx) => commandsRef.current.loadSegmentMask(id, idx),
      getRoiMeta: (u, p) => commandsRef.current.getRoiMeta(u, p),
      setRoiMeta: (u, p, patch) => commandsRef.current.setRoiMeta(u, p, patch),
      clearAnnotations: (s) => commandsRef.current.clearAnnotations(s),
      convertMeasureToRoi: (u) => commandsRef.current.convertMeasureToRoi(u),
      copyRoi: (u) => commandsRef.current.copyRoi(u),
      copyRois: (u) => commandsRef.current.copyRois(u),
      ownsRoi: (u) => commandsRef.current.ownsRoi(u),
      pasteRoi: () => commandsRef.current.pasteRoi(),
      duplicateRoi: (u) => commandsRef.current.duplicateRoi(u),
      getRoiWorldEntry: (u) => commandsRef.current.getRoiWorldEntry(u),
      placeRoiByWorld: (e) => commandsRef.current.placeRoiByWorld(e),
      placePointRoiAtWorld: (c, p) => commandsRef.current.placePointRoiAtWorld(c, p),
      interpolateRois: (u) => commandsRef.current.interpolateRois(u),
      maskToContours: (m, s, n, by) => commandsRef.current.maskToContours(m, s, n, by),
      listPaintedRois: () => commandsRef.current.listPaintedRois(),
      getMaskReplaceContext: (o) => commandsRef.current.getMaskReplaceContext(o),
      createRoi: (r, b) => commandsRef.current.createRoi(r, b),
      removeCreatedRoi: (u, p) => commandsRef.current.removeCreatedRoi(u, p),
      proposeRois: (r, b) => commandsRef.current.proposeRois(r, b),
      withdrawRoiProposals: (u, p) => commandsRef.current.withdrawRoiProposals(u, p),
      removeLabelVolume: (s, p) => commandsRef.current.removeLabelVolume(s, p),
      undo: () => commandsRef.current.undo(),
      redo: () => commandsRef.current.redo(),
    });
  }, [commandKey, compact, syncGroupId]);

  // ROI/Mask 作成時に紐付ける現在コンテキスト（患者・シリーズ・現在 ZCT）をレジストリへ。
  useEffect(() => {
    if (compact || syncGroupId || !roiContext) return;
    const id = viewportIdRef.current;
    setViewerContext(id, { ...roiContext, z: imageIndex });
    return () => clearViewerContext(id);
  }, [roiContext, imageIndex, compact, syncGroupId]);

  // global ROI（scope に "all" を含む）を現在スライス/チャンネルへ追従描画させる。
  // 最新値は ref から読むため依存なしで安定（slice 変更・store 変更の両方から呼ぶ）。
  const reconcileGlobalRois = useCallback(() => {
    if (compact || syncGroupId) return;
    const ctx = roiContextRef.current;
    if (!ctx) return;
    reconcileGlobalAnnotations(
      { viewportId: viewportIdRef.current, seriesUid: ctx.seriesUid, c: ctx.c, t: ctx.t, phases: ctx.phases },
      imageIdsRef.current,
      indexRef.current,
    );
  }, [compact, syncGroupId]);

  // scope 編集（ダイアログ/トグル）で store が変わったら追従を再評価。
  useEffect(() => {
    if (compact || syncGroupId || !roiContext) return;
    return subscribeRoiMaskStore(reconcileGlobalRois);
  }, [reconcileGlobalRois, compact, syncGroupId, roiContext]);

  // 時間連結の時相を変えたら、描きかけは取り消す（描き始めた時相に付き、画面から消えたように見えるため）。
  const phaseIndex = roiContext?.phases?.current;
  useEffect(() => {
    if (compact || syncGroupId || phaseIndex === undefined) return;
    const element = elementRef.current;
    const viewportId = viewportIdRef.current;
    if (element) cancelContourDrawing(ToolGroupManager.getToolGroup(`${viewportId}-tg`), viewportId, element);
  }, [phaseIndex, compact, syncGroupId]);

  // LUT 詳細設定のヒストグラム（ROI 内のみ）は、表示しているスライスに追従する。
  useEffect(() => {
    emitLutRoiSliceChange();
  }, [imageIndex, stackKey]);

  // スライス送り/スタック切替（C/T）・マウント時に global ROI の追従を反映。
  useEffect(() => {
    reconcileGlobalRois();
  }, [imageIndex, stackKey, reconcileGlobalRois]);

  // 保存済み ROI の復元（`fw/roi-manager-design.md` M5）。
  // スタックが確定したタイミングで、**このスタックに属する ROI だけ**を戻す
  // （SOP が一致しないものは別シリーズなので載せない＝座標の意味を壊さない）。
  useEffect(() => {
    if (compact || syncGroupId) return;
    const patientKey = roiContext?.patientKey;
    const seriesLabel = roiContext?.seriesLabel;
    if (!patientKey || !imageIds.length) return;
    let cancelled = false;
    const restoreOwner = {};
    let releaseSops: (() => void) | undefined;
    void loadRoisCached(patientKey).then((parsed) => {
      if (cancelled) return;
      const v = vp();
      if (!v) return;
      // 塗り ROI（マスク）は別テーブル。形の ROI が 1 件も無い患者でも戻す。
      void restoreMasks(patientKey, v);
      // 3D の solid（球を含む）と定規は台帳へ読む。時間連結は全時相のシリーズを読む（全時相の solid は別の時相に保存されている）。
      for (const uid of seriesToHydrate(roiContextRef.current?.seriesUid, roiContextRef.current?.phases?.seriesUids)) {
        void hydrateSolidsForSeries(patientKey, uid);
        void hydrateMeasuresForSeries(patientKey, uid);
      }
      if (!parsed.rois.length) return;
      const afterRestore = () => {
        try {
          csToolsUtilities.triggerAnnotationRenderForViewportIds([viewportIdRef.current]);
        } catch {
          /* 破棄途中は無視 */
        }
        // 復元した ROI にも global 追従の評価を通す（scope="all" が保存されていた場合）。
        reconcileGlobalRois();
      };
      const n = restoreRoisIntoStack(parsed.rois, imageIdsRef.current, v, patientKey, seriesLabel, {
        owner: restoreOwner,
        onRestored: afterRestore,
      });
      let others = 0;
      // 時間連結は、全時相の ROI を戻す（全時相の ROI は別の時相のシリーズに保存されている）。
      const phases = roiContextRef.current?.phases;
      if (phases) {
        const c = roiContextRef.current?.c ?? 0;
        const all: string[] = [];
        phases.seriesUids.forEach((_, ti) => {
          const ids = phases.stack(c, ti);
          all.push(...ids);
          if (ti === phases.current) return;
          others += restoreRoisIntoStack(parsed.rois, ids, v, patientKey, seriesLabel);
        });
        // 戻した範囲は「開いている」扱いにする（しないと、消した ROI が保存で復活する）。
        releaseSops = holdOpenSops(all);
      }
      if (n + others > 0) afterRestore();
    });
    return () => {
      releaseSops?.();
      cancelled = true;
      cancelDeferredRestore(restoreOwner);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roiContext?.patientKey, stackKey, imageIds.length, compact, syncGroupId]);

  const panned = isPanned(transform);
  // 校正済み画素値の単位（プラグインの getViewState().unit と同じ解決）。
  const calUnit = calibratedUnit(info);
  // スケールバーの上端・下端（現在の W/L 窓）。窓が未確定なら「—」。
  const barLabels = voi ? scaleBarLabels(voi.wc, voi.ww) : { max: "—", min: "—" };

  // DICOM 属性テキストオーバーレイ（4 隅、設定可能）。設定 or スライス変化(info)で再解決。
  const overlayCfg = useOverlayConfigSet();
  const dicomStyle = useMemo(() => dicomStyles(overlayFontSizeOf(overlayCfg)), [overlayCfg]);
  const dateFmt = useDateFormat(); // 日付・時刻の書式が変わったら再解決する
  // メタデータは画像の読み込み後に読めるので、表示の更新（スケールバー）のたびに読み直す。
  const rtImage = rtImageInfoFor(imageIds[imageIndex] ?? "");
  const dicomText = useMemo(
    () => (ov.text ? resolveOverlay(overlayCfg, imageIds[imageIndex]) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ov.text, overlayCfg, dateFmt, imageIds, imageIndex, info],
  );

  // SUV 校正済み(PET)なら SUV 値・単位・W/L を SUV 空間で表示する（本家準拠）。
  const suvScale = info?.suvScale;
  const suvUnit = info?.suvUnit ?? "SUV";
  // ビューア状態（必須情報）は画像外の上部ラベルエリアに常時表示する。
  const cursorValue = sample && !valueUnread
    ? sample.color
      ? `RGB(${sample.rgb?.[0]},${sample.rgb?.[1]},${sample.rgb?.[2]})`
      : sample.suvValue !== undefined
        ? `${sample.suvValue.toFixed(2)} ${suvUnit}`
        : `${fmtValue(sample.modalityValue ?? 0)}${calUnit ? " " + calUnit : ""}`
    : "—";
  const cursorXY = sample ? `${sample.fx.toFixed(1)}, ${sample.fy.toFixed(1)}` : "—";
  // Fusion 中の前景値。ワープ後・補間後の値がそのまま入っている（`fusionProbe` の注記）。
  // カーソルが前景ボリュームの外にあるときは「—」＝そこに前景が無いことを示す。
  const fgCursorValue = fgSample && !valueUnread
    ? fgSample.suv
      ? `${fgSample.value.toFixed(2)} ${fgSample.unit}`
      : `${fmtValue(fgSample.value)}${fgSample.unit ? " " + fgSample.unit : ""}${fgSample.percent !== undefined ? ` (${fgSample.percent.toFixed(0)}%)` : ""}`
    : "—";

  const imagePanel = (
    // data-graphy-image-panel: 画像キャンバス領域の目印。タイル枠の右クリックメニューは
    // この内側では開かず、右ドラッグ（設定のツール。既定は Zoom）を優先させる（Viewer2DScreen 参照）。
    <div data-graphy-image-panel style={fill ? { ...wrap, flex: 1, height: "auto" } : { ...wrap, height: height ?? 512 }}>
      {/* 画像・オーバーレイ一式を入れる枠。スケールバー ON のときは右に固定幅の列を空け、OFF なら従来どおり全面。
          オーバーレイの座標はこの枠が基準になるので、列の分だけ縮んでも位置がずれない。 */}
      <div style={{ position: "absolute", top: 0, bottom: 0, left: 0, right: valueScaleBar ? SCALE_BAR_WIDTH : 0 }}>
      {compact && toneState && toneState.tone !== "linear" && (
        <span data-testid="status-voi-tone" data-tone={toneState.tone} style={toneCellBadge}>
          {toneState.tone === "sigmoid" ? "SIGMOID" : "VOI LUT"}
        </span>
      )}
      {/* 深層: ピクセル canvas（Cornerstone3D が内部に canvas を生成） */}
          <div ref={elementRef} data-testid="viewer2d-canvas-host" style={pixelLayer} />
          {colorProblem && <ColorProblemOverlay found={colorProblem} />}
          {rangePick && (
            <div
              data-testid="wl-range-pick"
              style={rangePickLayer}
              onPointerDown={(e) => {
                e.stopPropagation();
                if (e.button !== 0) return;
                e.currentTarget.setPointerCapture?.(e.pointerId);
                const p = pointIn(e);
                setRangeDrag({ x0: p.x, y0: p.y, x1: p.x, y1: p.y });
              }}
              onPointerMove={(e) => {
                if (!rangeDrag) return;
                const p = pointIn(e);
                setRangeDrag({ ...rangeDrag, x1: p.x, y1: p.y });
              }}
              onPointerUp={(e) => {
                if (!rangeDrag) return;
                const p = pointIn(e);
                const box = { ...rangeDrag, x1: p.x, y1: p.y };
                setRangeDrag(null);
                // クリックだけでは決めない（もう一度ドラッグできる）。
                if (Math.abs(box.x1 - box.x0) < RANGE_PICK_MIN_PX || Math.abs(box.y1 - box.y0) < RANGE_PICK_MIN_PX) return;
                rangePick.done(windowOfRegion(box));
              }}
              onContextMenu={(e) => e.preventDefault()}
            >
              <div style={rangePickHint}>{t("viewer2d.wl.range.hint")}</div>
              {rangeDrag && (
                <div
                  data-testid="wl-range-box"
                  style={{
                    ...rangePickBox,
                    left: Math.min(rangeDrag.x0, rangeDrag.x1),
                    top: Math.min(rangeDrag.y0, rangeDrag.y1),
                    width: Math.abs(rangeDrag.x1 - rangeDrag.x0),
                    height: Math.abs(rangeDrag.y1 - rangeDrag.y0),
                  }}
                />
              )}
            </div>
          )}
          {/* プラグインの値マップ（H4a）。base 画像の表示矩形に重ね、対象スライスのときだけ出す。
              出所が分かるようにラベルを添える（プラグインの出力を本体の描画と混同させない）。 */}
          {pluginOverlay && imageRect && pluginOverlay.imageId === imageIds[imageIndex] && (
            <>
              <canvas
                ref={setOverlayCanvas}
                data-testid="plugin-overlay-canvas"
                style={{ ...overlayPlacement(imageRect), pointerEvents: "none" }}
              />
              <div data-testid="plugin-overlay-label" style={pluginOverlayLabel}>
                {t("viewer2d.plugin.overlayLabel", { name: pluginOverlay.label ?? "plugin" })}
              </div>
            </>
          )}
          {/* Fusion 等のオーバーレイ。base 画像の表示矩形に重ねる（wrap の overflow:hidden でクリップ）。 */}
          {renderOverlay && imageRect && renderOverlay({
            rect: imageRect,
            imageId: imageIds[imageIndex] ?? "",
            index: imageIndex,
            count: imageIds.length,
            viewportId: viewportIdRef.current,
          })}
          {/* リファレンスライン: 他シリーズの現在スライス面がこのビューと交差する線。 */}
          {referenceLinesEnabled && refSegments.length > 0 && (
            <svg style={refLineSvg}>
              {refSegments.map((s, i) => {
                const mx = (s.x1 + s.x2) / 2;
                const my = (s.y1 + s.y2) / 2;
                return (
                  <g key={i}>
                    <line x1={s.x1} y1={s.y1} x2={s.x2} y2={s.y2} stroke={s.color} strokeWidth={1.5} strokeDasharray="5 4" opacity={0.9} />
                    {s.label && (
                      <text x={mx + 4} y={my - 4} fill={s.color} fontSize={11} style={refLineText}>
                        {s.label}
                      </text>
                    )}
                  </g>
                );
              })}
            </svg>
          )}
          {/* 3D ポイント: 指した点の印。表示面にあれば十字、面外なら距離、範囲外・座標系違いは理由。 */}
          {crossMarker && <CrossPointMarker status={crossMarker.status} x={crossMarker.x} y={crossMarker.y} t={t} style={refLineSvg} />}
          {/* パラメトリック 3D 球のライブ断面円プレビュー。 */}
          {sphereCircles.length > 0 && (
            <svg style={refLineSvg}>
              {sphereCircles.map((c, i) => (
                <g key={i}>
                  <polygon data-testid="sphere-preview" points={c.points.map((p) => `${p[0]},${p[1]}`).join(" ")} fill="none" stroke={c.color} strokeWidth={1.5} strokeDasharray="4 3" opacity={0.9} />
                  <circle cx={c.cx} cy={c.cy} r={1.5} fill={c.color} />
                  {c.label && <text x={Math.max(...c.points.map((p) => p[0])) + 4} y={c.cy} fill={c.color} fontSize={11} style={refLineText}>{c.label}</text>}
                </g>
              ))}
            </svg>
          )}
          {/* 患者の向き（A/P・R/L・H/F）。四辺に表示。pointer-events:none。 */}
          {ov.orientation && markers && (
            <>
              <div data-testid="orientation-marker-top" style={{ ...markerBase, top: 4, left: "50%", transform: "translateX(-50%)" }}>{relabel(markers.top, orientationScheme)}</div>
              <div data-testid="orientation-marker-bottom" style={{ ...markerBase, bottom: 4, left: "50%", transform: "translateX(-50%)" }}>{relabel(markers.bottom, orientationScheme)}</div>
              <div data-testid="orientation-marker-left" style={{ ...markerBase, left: 6, top: "50%", transform: "translateY(-50%)" }}>{relabel(markers.left, orientationScheme)}</div>
              <div data-testid="orientation-marker-right" style={{ ...markerBase, right: 6, top: "50%", transform: "translateY(-50%)" }}>{relabel(markers.right, orientationScheme)}</div>
              {orientationScheme === "quadruped" && (
                <div data-testid="orientation-scheme-badge" title={t("series.orientationScheme.badgeHelp")} style={{ ...markerBase, top: 22, left: "50%", transform: "translateX(-50%)", fontSize: 10, fontWeight: 600, opacity: 0.85 }}>
                  {t("series.orientationScheme.badge")}
                </div>
              )}
            </>
          )}
          {/* RT Image の装置の条件（右下）。長さがアイソセンタ面の値であることを画像の上に出す。 */}
          {ov.text && rtImage && (
            <div data-testid="rtimage-info" style={{ ...markerBase, right: 8, bottom: 8, textAlign: "right", fontSize: 12 }}>
              {rtImage.gantryDeg !== null && <div>{t("rtimage.gantry", { v: rtImage.gantryDeg })}</div>}
              <div>{t("rtimage.distances", { sid: rtImage.sidMm === null ? t("rtimage.absent") : `${rtImage.sidMm} mm`, sad: rtImage.sadMm === null ? t("rtimage.absent") : `${rtImage.sadMm} mm` })}</div>
              <div>{rtImage.isocenterSpacing
                ? t("rtimage.isocenter", { v: rtImage.isocenterSpacing[1].toFixed(3) })
                : t("rtimage.noSpacing")}</div>
            </div>
          )}
          {/* 左下の積み上げ枠: スケールバー（Caliper）を上、DICOM 属性テキストの左下を下に積む。
              以前は別々の絶対配置で、左下に文字を設定するとバーが最下行に重なっていた。
              校正あり=黄/mm・cm、なし=グレー/px。 */}
          {((ov.caliper && scaleBar) || (dicomText && dicomText.bottomLeft.length > 0)) && (
            <div data-testid="bottom-left-stack" style={bottomLeftStack}>
              {ov.caliper && scaleBar && (
                <div
                  data-testid="scale-bar"
                  style={{ ...scaleWrap, width: scaleBar.lengthPx, marginBottom: dicomText && dicomText.bottomLeft.length > 0 ? 4 : 8 }}
                >
                  <div style={{ ...scaleLabel, color: scaleBar.calibrated ? CAL_COLOR : UNCAL_COLOR }}>
                    {scaleBar.label}
                  </div>
                  <div style={{ position: "relative", height: 8 }}>
                    <div style={{ ...scaleLine, borderBottomColor: scaleBar.calibrated ? CAL_COLOR : UNCAL_COLOR }} />
                    <div style={{ ...scaleTickL, background: scaleBar.calibrated ? CAL_COLOR : UNCAL_COLOR }} />
                    <div style={{ ...scaleTickR, background: scaleBar.calibrated ? CAL_COLOR : UNCAL_COLOR }} />
                  </div>
                </div>
              )}
              {dicomText && <CornerText lines={dicomText.bottomLeft} style={dicomStyle.blStacked} testId="corner-text-bl" />}
            </div>
          )}
          {/* ROI 統計の隅一覧（placement="corner"）＋ ROI 脇の #n バッジ。
              DICOM 属性テキストの右下と重ならないよう、統計はその上へ積む。 */}
          {roiStatRows.length > 0 && (
            <>
              <svg style={refLineSvg}>
                {roiStatRows.map((r) =>
                  r.cx === null || r.cy === null ? null : (
                    <text
                      key={r.uid}
                      x={r.cx}
                      y={r.cy}
                      fill={r.selected ? ROI_BADGE_SELECTED : ROI_BADGE_COLOR}
                      fontSize={12}
                      textAnchor="middle"
                      style={refLineText}
                    >
                      #{r.index}
                    </text>
                  ),
                )}
              </svg>
              <div data-testid="roi-stats-corner" style={roiStatsCornerBox}>
                {roiStatRows.map((r) => (
                  <div
                    key={r.uid}
                    style={{ color: r.selected ? ROI_BADGE_SELECTED : ROI_BADGE_COLOR, whiteSpace: "nowrap" }}
                  >
                    <span style={{ opacity: 0.8 }}>#{r.index}</span>
                    {r.label ? ` ${r.label}` : ""}
                    {r.summary ? `  ${r.summary}` : ""}
                  </div>
                ))}
              </div>
            </>
          )}
          {/* DICOM 属性テキスト（4 隅・設定可能）。viewer 状態行(zoom/WL,cursor)の下に重ねる。 */}
          {dicomText && (
            <>
              <CornerText lines={dicomText.topLeft} style={dicomStyle.tl} testId="corner-text-tl" />
              <CornerText lines={dicomText.topRight} style={dicomStyle.tr} testId="corner-text-tr" />
              <CornerText lines={dicomText.bottomRight} style={dicomStyle.br} testId="corner-text-br" />
            </>
          )}
      {/* 🔴 まだ来ていない（`pendingImages`）なら読み込み中。**そもそも無い**なら
          待たせずにそう言う。空のスタックを「取得に失敗しました」にはしない。 */}
      {loading && !error && (imageIds.length > 0 || pendingImages) && (
        <div style={overlayCenter}>
          <LoadingSpinner size={28} />
          <div>{t("common.loading")}</div>
        </div>
      )}
      {loading && !error && imageIds.length === 0 && !pendingImages && (
        <div style={overlayCenter} data-testid="viewer2d-no-images">{t("viewer2d.noImages")}</div>
      )}
      {/* 初回ロード後のスライス送りで、まだ未取得のスライスを待っている間の視覚フィードバック。 */}
      {!loading && sliceLoading && !error && (
        <div style={sliceLoadingBadge}>
          <LoadingSpinner size={20} />
        </div>
      )}
      {error && !colorProblem && (
        <div style={{ ...overlayCenter, color: "#ff8a80" }} data-testid="viewer2d-error">
          {t("common.fetchError", { error })}
        </div>
      )}
      </div>
      {valueScaleBar && (
        <div data-testid="scalebar" style={scaleBarColumn}>
          <div data-testid="scalebar-max" style={scaleBarText}>{barLabels.max}</div>
          <canvas ref={barCanvasRef} data-testid="scalebar-canvas" width={1} height={256} style={scaleBarCanvas} />
          <div data-testid="scalebar-min" style={scaleBarText}>{barLabels.min}</div>
          <div data-testid="scalebar-unit" style={scaleBarUnit}>{calUnit}</div>
        </div>
      )}
    </div>
  );

  // LUT ダイアログ（position:fixed でツリー位置に依存しない）
  const lutDialogEl = showLutDialog ? (
    <LutDialog
      currentLutName={activeLutName}
      onSelect={applyLut}
      onClose={() => setShowLutDialog(false)}
      advanced={{
        mode: "tone",
        applyOnOpen: false,
        canSeries: imageIdsRef.current.length > 1,
        loadContext: (scope, onProgress) =>
          loadLutContext(
            scope === "series" ? [...imageIdsRef.current] : [imageIdsRef.current[indexRef.current]].filter(Boolean),
            onProgress,
          ).then((c) => (c ? { ...c, baseLut: lutDataRef.current, window: currentWindowValues() } : c)),
        onApplyUserLut: applyUserLut,
        current: userLutRef.current?.lut ?? null,
        roi: compact || syncGroupId || !roiContext ? undefined : createLutRoiSource2d(getLutRoiContext),
      }}
    />
  ) : null;

  // カラー(RGB)画像は LUT/Invert を無効化（適用不可・エラー回避）。
  const isColor = isColorImage(info);

  // グリッドセル用: 画像＋オーバーレイのみ。
  if (compact) return <>{imagePanel}{lutDialogEl}</>;

  return (
    <>
    <div style={{
      display: "flex",
      gap: 12,
      alignItems: fill ? "stretch" : "flex-start",
      ...(fill ? { flex: 1, minHeight: 0 } : {}),
    }}>
      <div style={{
        flex: "1 1 auto",
        minWidth: 0,
        ...(fill ? { display: "flex", flexDirection: "column", minHeight: 0 } : {}),
      }}>
        {/* 画像外の状態ラベルエリア（必須情報）。 */}
        <StatusBar hidden={!chrome}>
          {(compact) => (
          <>
          {/* 項目は左グループに入れて折り返さない。カーソルの出入りで値の幅が変わっても
              Info が 2 行目へ落ちてバーの高さ（＝画像の位置）が跳ばないようにする。 */}
          <div style={compact ? { ...statusGroup, gap: 6 } : statusGroup}>
          <StatusItem testId="status-zoom" label={t("viewer.status.zoom")} value={`${Math.round(transform.zoom * 100)}%`} />
          {panned && <span style={panBadge}>{t("viewer.panned")}</span>}
          <StatusItem
            testId="status-wl"
            label={t("viewer.status.wl")}
            value={
              voi
                ? suvScale
                  ? voi.ww * suvScale >= 1
                    ? `${(voi.wc * suvScale).toFixed(2)}/${(voi.ww * suvScale).toFixed(2)}`
                    : `${fmtValue(voi.wc * suvScale)}/${fmtValue(voi.ww * suvScale)}` // %ID/cc など小さい値を 0.00 に潰さない
                  : voi.ww >= 10
                    ? `${Math.round(voi.wc)}/${Math.round(voi.ww)}`
                    : `${fmtValue(voi.wc)}/${fmtValue(voi.ww)}` // ADC など値域の小さい画像を 0/0 に潰さない
                : "—"
            }
          />
          {!compact && wlSource && voi && (
            <span
              data-testid="status-wl-origin"
              data-origin={wlSource.origin}
              data-reason={wlSource.reason ?? ""}
              style={wlSource.reason ? wlSourceFallbackBadge : wlSourceBadge}
              title={
                wlSource.reason
                  ? t("wlSource.fallbackDetail", {
                      center: fmtValue(wlSource.dicom?.center ?? 0),
                      width: fmtValue(wlSource.dicom?.width ?? 0),
                      min: fmtValue(wlSource.data?.lo ?? 0),
                      max: fmtValue(wlSource.data?.hi ?? 0),
                    })
                  : t("wlSource.label")
              }
            >
              {t(windowSourceLabelKey(wlSource))}
            </span>
          )}
          {toneState && toneState.tone !== "linear" && (
            <span data-testid="status-voi-tone" data-tone={toneState.tone} style={wlSourceBadge} title={t("viewer2d.wl.adjust.tone.badge")}>
              {toneState.tone === "sigmoid" ? "SIGMOID" : "VOI LUT"}
            </span>
          )}
          {!compact && info?.modalityLut?.reason && (
            <span data-testid="status-modality-lut" data-reason={info.modalityLut.reason} style={wlSourceFallbackBadge}>
              {t(`modalityLut.reason.${info.modalityLut.reason}`)}
            </span>
          )}
          {fusionActive ? (
            // Fusion 中は前景と背景を同時に出す。1 行に並べると「どちらの値か」が読めないので、
            // 「値」ラベルの右に前景／背景を上下 2 段で積む。
            <span style={statusItem}>
              <span style={statusKey}>{t("viewer.status.value")}</span>
              <span style={statusStack}>
                <span style={statusStackRow}>
                  <span style={statusSubKey}>{t("viewer.status.valueForeground")}</span>
                  <span data-testid="status-value-fg" style={statusVal}>{fgCursorValue}</span>
                </span>
                <span style={statusStackRow}>
                  <span style={statusSubKey}>{t("viewer.status.valueBackground")}</span>
                  <span data-testid="status-value" style={statusVal}>{cursorValue}</span>
                </span>
              </span>
            </span>
          ) : (
            <StatusItem testId="status-value" label={t("viewer.status.value")} value={cursorValue} minWidth="7ch" />
          )}
          {layerSamples.length > 0 && (
            <StatusItem
              testId="status-value-layers"
              label={t("viewer.status.valueLayers")}
              value={layerSamples.map((l) => `${l.label} ${l.value == null || valueUnread ? "—" : fmtValue(l.value)}`).join(" / ")}
            />
          )}
          <StatusItem testId="status-xy" label={t("viewer.status.xy")} value={cursorXY} minWidth="12ch" />
          </div>
          {keyImageMarked && (
            <span data-testid="keyimage-badge" title={t("keyImage.badge")} style={keyImageBadge}>★</span>
          )}
          {/* 必須情報ラベル横の Info ボタン（右の情報パネルの On/Off）。常に右端に固定。 */}
          <button
            onClick={() => setShowInfo((v) => !v)}
            aria-pressed={showInfo}
            data-testid="viewer-info-toggle"
            title={t("viewer.info.toggle")}
            style={{ ...infoBtn, ...(showInfo ? infoBtnOn : null), flexShrink: 0, ...(compact ? infoBtnCompact : null) }}
          >
            {compact ? "i" : t("viewer.info.btn")}
          </button>
          </>
          )}
        </StatusBar>
        {imagePanel}

        {/* 操作バー（canvas の外＝ツール入力と競合しない）。showControls=false で畳む。 */}
        {showControls && chrome && (
        <OverflowRow style={toolbar} moreTestId="viewer-toolbar-more">
          <button onClick={fit} style={btn} title={t("viewer.fit")}><ToolIcon file={UI_ICON_FILES.fit} size={16} /></button>
          <button
            onClick={togglePan}
            style={{ ...btn, ...(panMode ? infoBtnOn : null) }}
            aria-pressed={panMode}
            title={t("viewer.pan")}
          >
            <ToolIcon id={TOOL_IDS.pan} size={16} style={panMode ? ACTIVE_ICON_STYLE : undefined} />
          </button>
          <button data-testid="viewer-zoom-out-btn" onClick={() => zoomBy(1 / 1.2)} style={btn} title={t("viewer.zoomOut")}>−</button>
          <button data-testid="viewer-zoom-in-btn" onClick={() => zoomBy(1.2)} style={btn} title={t("viewer.zoomIn")}>＋</button>
          <button onClick={rotate90} style={btn} title={t("viewer.rotate")}><ToolIcon file={UI_ICON_FILES.rotate} size={16} /></button>
          <button onClick={flipH} style={btn} title={t("viewer.flipH")}><ToolIcon file={UI_ICON_FILES.flipH} size={16} /></button>
          <button onClick={flipV} style={btn} title={t("viewer.flipV")}><ToolIcon file={UI_ICON_FILES.flipV} size={16} /></button>
          <button
            onClick={toggleInvert}
            disabled={isColor}
            style={{ ...btn, ...(inverted ? infoBtnOn : null), ...(isColor ? btnDisabled : null) }}
            title={t("viewer.invert")}
          >
            <ToolIcon file={UI_ICON_FILES.invert} size={16} style={inverted ? ACTIVE_ICON_STYLE : undefined} />
          </button>
          <button
            data-testid="viewer-lut-button"
            onClick={() => setShowLutDialog(true)}
            disabled={isColor}
            style={{ ...btn, ...(activeLutName ? infoBtnOn : null), ...(isColor ? btnDisabled : null) }}
            title={t("viewer.lut")}
          >
            {t("viewer.lut")}
          </button>
          <button onClick={reset} style={btn} title={t("viewer.reset")}><ToolIcon file={UI_ICON_FILES.reset} size={16} /></button>
          <span data-sep="" style={{ width: 1, alignSelf: "stretch", background: "#dde4ea", margin: "0 2px" }} />
          <button data-testid="viewer-undo-btn" onClick={undo} disabled={!canUndo} style={btn} title={t("viewer.undo")}>↶</button>
          <button data-testid="viewer-redo-btn" onClick={redo} disabled={!canRedo} style={btn} title={t("viewer.redo")}>↷</button>
        </OverflowRow>
        )}
      </div>

      {/* 右サイド: 輝度/ボクセル/FOV のキャリブレーション情報＋マウス座標＋ライブ WW/WL。
          Off にすると非表示になり、画像パネルがこの領域まで広がる。 */}
      {showInfo && (colorProblem
        ? <ImageInfoPanel info={colorProblem.info} photometricNote={colorProblemNote(t, colorProblem)} />
        : <ImageInfoPanel info={info} sample={valueUnread ? null : sample} voi={voi} windowSource={wlSource} />)}
    </div>
    {lutDialogEl}
    </>
  );
}

function CornerText({ lines, style, testId }: { lines: string[]; style: React.CSSProperties; testId?: string }) {
  if (!lines.length) return null;
  return (
    <div data-testid={testId} style={style}>
      {lines.map((l, i) => (
        <div key={i}>{l}</div>
      ))}
    </div>
  );
}

/** #n バッジと隅一覧の色。選択中は Cornerstone の選択色（緑）に合わせる。 */
const ROI_BADGE_COLOR = "#ffe082";
const ROI_BADGE_SELECTED = "#69f0ae";

/**
 * 隅一覧の箱。DICOM 属性テキストの右下（`dicomBR`）と場所が競合するので、**その上へ積む**
 * （利用者が右下にタグを割り当てていても潰さない）。`bottom` は dicomBR ぶんの余白を見込む。
 */
const roiStatsCornerBox: React.CSSProperties = {
  position: "absolute",
  right: 6,
  bottom: 4,
  display: "flex",
  flexDirection: "column-reverse",
  alignItems: "flex-end",
  gap: 1,
  maxWidth: "70%",
  maxHeight: "45%",
  overflow: "hidden",
  fontSize: 11,
  lineHeight: 1.35,
  textShadow: "0 0 3px #000, 0 0 2px #000",
  pointerEvents: "none",
};

/** 4 隅の文字（`fontSize` は環境設定の文字サイズ。既定 12px）。 */
function dicomStyles(fontSize: number): Record<"tl" | "tr" | "bl" | "br" | "blStacked", React.CSSProperties> {
  const base: React.CSSProperties = {
    position: "absolute",
    display: "flex",
    flexDirection: "column",
    gap: 1,
    color: "#e8eef3",
    fontSize,
    lineHeight: 1.35,
    textShadow: "0 0 3px #000, 0 0 2px #000",
    pointerEvents: "none",
    maxWidth: "46%",
    whiteSpace: "nowrap",
  };
  return {
    tl: { ...base, top: 4, left: 6, alignItems: "flex-start", textAlign: "left" },
    tr: { ...base, top: 4, right: 6, alignItems: "flex-end", textAlign: "right" },
    // 下の隅も設定画面と同じ上からの順（1 行目が上）。下端に寄せ、行が増えると上へ伸びる。
    bl: { ...base, bottom: 4, left: 6, alignItems: "flex-start", textAlign: "left" },
    br: { ...base, bottom: 4, right: 6, alignItems: "flex-end", textAlign: "right" },
    // 左下の積み上げ枠（`bottomLeftStack`）の中で使う。位置は枠が決める。
    blStacked: { ...base, position: "static", maxWidth: "100%", alignItems: "flex-start", textAlign: "left" },
  };
}

const keyImageBadge: React.CSSProperties = { color: "#ff6900", fontSize: 16, lineHeight: 1, marginRight: 6, flexShrink: 0 };

/** 状態バーがこの幅（px）未満なら詰めて表示する（文字 11px・間隔 8px・Info を「i」）。 */
const STATUS_BAR_COMPACT_BELOW_PX = 460;

/**
 * 画像外の状態バー。自分の幅を測り、狭ければ詰めた表示を子に指示する。
 * 高さは常に固定（`STATUS_BAR_HEIGHT_PX`）なので、詰めても・Fusion で値が 2 段になっても画像の位置は変わらない。
 */
function StatusBar({ children, hidden }: { children: (compact: boolean) => React.ReactNode; hidden?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => setCompact(el.getBoundingClientRect().width < STATUS_BAR_COMPACT_BELOW_PX);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <div ref={ref} data-compact={compact || undefined} style={{ ...(compact ? { ...statusBar, ...statusBarCompact } : statusBar), ...(hidden ? { display: "none" } : null) }}>
      {children(compact)}
    </div>
  );
}

function StatusItem({ label, value, testId, minWidth }: { label: string; value: string; testId?: string; minWidth?: string }) {
  return (
    <span style={statusItem}>
      <span style={statusKey}>{label}</span>
      <span data-testid={testId} style={minWidth ? { ...statusVal, ...statusValReserved, minWidth } : statusVal}>{value}</span>
    </span>
  );
}

// 値の欄は Fusion 中に前景／背景の 2 段になる。2 段分（15px × 2）＋上下 padding 5px × 2 ＋ border 1px × 2 を常に確保し、
// Fusion の有無・カーソルの値で画像（黒枠）の高さを動かさない。
const STATUS_BAR_ROW_PX = 15;
const STATUS_BAR_HEIGHT_PX = STATUS_BAR_ROW_PX * 2 + 10 + 2;
const statusBar: React.CSSProperties = {
  height: STATUS_BAR_HEIGHT_PX,
  boxSizing: "border-box",
  display: "flex",
  alignItems: "center",
  gap: 14,
  flexWrap: "nowrap",
  padding: "5px 10px",
  marginBottom: 6,
  background: "#eef2f6",
  border: "1px solid #dde4ea",
  borderRadius: 6,
  fontSize: 12,
  fontVariantNumeric: "tabular-nums",
};
// 狭いビューア（グリッド表示など）用。文字と余白を詰める。高さは 1 行のまま。
// 高さは通常表示と同じ固定値（statusBar）のまま、詰めても画像の大きさを変えない。
const wlSourceBadge: React.CSSProperties = {
  alignSelf: "center",
  padding: "0 6px",
  border: "1px solid #c8d3dd",
  borderRadius: 8,
  fontSize: 10,
  color: "#4a5a68",
  whiteSpace: "nowrap",
};
const toneCellBadge: React.CSSProperties = {
  position: "absolute", top: 4, left: "50%", transform: "translateX(-50%)", zIndex: 4, pointerEvents: "none",
  fontSize: 9, lineHeight: "13px", padding: "0 4px", borderRadius: 7, background: "#fff", color: "#0b5cad", border: "1px solid #0b5cad",
};
const wlSourceFallbackBadge: React.CSSProperties = { ...wlSourceBadge, borderColor: "#c98a00", color: "#8a5a00", background: "#fff6e0" };
const statusBarCompact: React.CSSProperties = { fontSize: 11, gap: 6, padding: "5px 8px" };
const infoBtnCompact: React.CSSProperties = { padding: "0 7px", fontSize: 11, fontWeight: 600 };
// 状態項目の左グループ。狭いときは末尾が切れる（折り返してバーを高くしない）。
const statusGroup: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 14,
  flex: "1 1 auto",
  minWidth: 0,
  overflow: "hidden",
  whiteSpace: "nowrap",
};
const statusItem: React.CSSProperties = { display: "inline-flex", gap: 5, alignItems: "baseline", flexShrink: 0 };
// カーソル値・XY は「—」と数値で幅が変わるので、幅を予約して横揺れさせない。
const statusValReserved: React.CSSProperties = { display: "inline-block" };
const infoBtn: React.CSSProperties = {
  padding: "2px 9px",
  border: "1px solid #cdd5de",
  borderRadius: 5,
  background: "#fff",
  color: "#33404d",
  cursor: "pointer",
  fontSize: 12,
};
// border は基底ボタンと同じくショートハンドで指定する（borderColor 単独だと shorthand と混在し
// React の「Removing a style property during rerender (borderColor)」警告が出るため）。
const infoBtnOn: React.CSSProperties = { background: "#0b5cad", border: "1px solid #0b5cad", color: "#fff" };
const btnDisabled: React.CSSProperties = { opacity: 0.45, cursor: "not-allowed" };
const statusKey: React.CSSProperties = { color: "#6b7785" };
const statusVal: React.CSSProperties = { color: "#1a2530", fontWeight: 600 };
// Fusion 中の二段表示（前景／背景）。行高を詰めて、状態バーが 1 行のときと同じ高さに収める。
const statusStack: React.CSSProperties = { display: "inline-flex", flexDirection: "column" };
const statusStackRow: React.CSSProperties = {
  display: "inline-flex", gap: 4, alignItems: "baseline", height: STATUS_BAR_ROW_PX, lineHeight: `${STATUS_BAR_ROW_PX}px`,
};
const statusSubKey: React.CSSProperties = { color: "#6b7785", fontSize: 11 };

const wrap: React.CSSProperties = {
  position: "relative",
  width: "100%",
  height: 512,
  background: "#000",
  borderRadius: 6,
  overflow: "hidden",
};
// 値スケールバーの列。幅は SCALE_BAR_WIDTH で固定（ラベルが長くても列は伸ばさず、画像領域の幅を全タイルで揃える）。
const scaleBarColumn: React.CSSProperties = {
  position: "absolute",
  top: 0,
  right: 0,
  bottom: 0,
  width: SCALE_BAR_WIDTH,
  boxSizing: "border-box",
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  gap: 3,
  padding: "6px 2px",
  background: "#000",
  pointerEvents: "none",
};
const scaleBarText: React.CSSProperties = {
  maxWidth: "100%",
  overflow: "hidden",
  whiteSpace: "nowrap",
  fontSize: 10,
  lineHeight: "12px",
  height: 12,
  color: "#e6edf5",
  fontVariantNumeric: "tabular-nums",
};
// 単位（例: ×10⁻³ mm²/s）は 56px の列に収まらないので、折り返して全部見せる。
const scaleBarUnit: React.CSSProperties = { ...scaleBarText, height: "auto", minHeight: 12, whiteSpace: "normal", overflowWrap: "anywhere", textAlign: "center", fontSize: 9, lineHeight: "11px", color: "#9fb0c3" };
const scaleBarCanvas: React.CSSProperties = {
  flex: 1,
  minHeight: 16,
  width: 14,
  border: "1px solid #6b7785",
  boxSizing: "border-box",
};
const pixelLayer: React.CSSProperties = {
  position: "absolute",
  inset: 0,
  // ⚠️ タッチ端末では、これが無いと画像上のドラッグがブラウザのページスクロール／ピンチズームに
  // 奪われ、W/L も Pan も効かない（`fw/mobile-ui-design.md` §3.3）。ブラウザ既定のジェスチャを
  // すべて止めて、Cornerstone のツールに渡す。マウス操作には影響しない。
  touchAction: "none",
};
/** プラグインオーバーレイの出所ラベル（本体の描画と混同させないための表示）。 */
const pluginOverlayLabel: React.CSSProperties = {
  position: "absolute",
  left: 8,
  bottom: 8,
  padding: "2px 6px",
  borderRadius: 3,
  background: "rgba(11,92,173,0.75)",
  color: "#fff",
  font: "11px/1.4 monospace",
  pointerEvents: "none",
};
const refLineSvg: React.CSSProperties = {
  position: "absolute",
  inset: 0,
  width: "100%",
  height: "100%",
  pointerEvents: "none",
  overflow: "visible",
};
const refLineText: React.CSSProperties = {
  paintOrder: "stroke",
  stroke: "#000",
  strokeWidth: 2,
  fontVariantNumeric: "tabular-nums",
};
const panBadge: React.CSSProperties = {
  padding: "1px 6px",
  borderRadius: 4,
  background: "#1565c0",
  color: "#fff",
  fontSize: 11,
};
// スケールバー色: 校正あり=黄、校正なし(px)=グレー。
const CAL_COLOR = "#ffeb3b";
const UNCAL_COLOR = "#9e9e9e";
/** 左下の積み上げ枠（バーが上・文字が下端）。文字の行数が増えると、バーはそのぶん上へ押し上がる。 */
const bottomLeftStack: React.CSSProperties = {
  position: "absolute",
  left: 6,
  bottom: 4,
  display: "flex",
  flexDirection: "column",
  alignItems: "flex-start",
  maxWidth: "46%",
  pointerEvents: "none",
};
// 枠の左端から 6px 内側へ寄せて、見た目の左 12px を保つ（左下が空のときは従来と同じ位置）。
const scaleWrap: React.CSSProperties = {
  marginLeft: 6,
  pointerEvents: "none",
};
const scaleLabel: React.CSSProperties = {
  textAlign: "right",
  fontSize: 11,
  fontWeight: 600,
  marginBottom: 2,
  textShadow: "0 0 3px #000",
  fontVariantNumeric: "tabular-nums",
};
const scaleLine: React.CSSProperties = {
  position: "absolute",
  left: 0,
  right: 0,
  bottom: 0,
  borderBottom: "2px solid",
};
const scaleTickL: React.CSSProperties = { position: "absolute", left: 0, bottom: 0, width: 2, height: 8 };
const scaleTickR: React.CSSProperties = { position: "absolute", right: 0, bottom: 0, width: 2, height: 8 };
const markerBase: React.CSSProperties = {
  position: "absolute",
  color: "#ffd54f",
  fontSize: 13,
  fontWeight: 700,
  letterSpacing: 0.5,
  textShadow: "0 0 3px #000",
  pointerEvents: "none",
};
const overlayCenter: React.CSSProperties = {
  position: "absolute",
  top: "50%",
  left: "50%",
  transform: "translate(-50%,-50%)",
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  gap: 8,
  color: "#cfd8dc",
  fontSize: 13,
  pointerEvents: "none",
};
// スライス送り待ち中の円形インジケータ。タイル右上に小さく重ねて表示し、
// 直前スライスの表示自体は隠さない（layoutPending/overlayCenter は初回ロード専用）。
const sliceLoadingBadge: React.CSSProperties = {
  position: "absolute",
  top: 8,
  right: 8,
  background: "rgba(0,0,0,0.45)",
  borderRadius: "50%",
  padding: 4,
  display: "flex",
  pointerEvents: "none",
};
const toolbar: React.CSSProperties = {
  display: "flex",
  flexWrap: "nowrap",
  gap: 6,
  marginTop: 6,
  overflowX: "auto",
  paddingBottom: 2,
};
const btn: React.CSSProperties = {
  flexShrink: 0,
  minWidth: 34,
  padding: "4px 8px",
  border: "1px solid #cdd5de",
  borderRadius: 6,
  background: "#fff",
  cursor: "pointer",
  fontSize: 13,
};

const rangePickLayer: React.CSSProperties = { position: "absolute", inset: 0, zIndex: 20, cursor: "crosshair", touchAction: "none" };
const rangePickHint: React.CSSProperties = {
  position: "absolute", left: 0, right: 0, top: 0, padding: "5px 8px", background: "rgba(11,92,173,0.92)",
  color: "#fff", fontSize: 13, textAlign: "center", pointerEvents: "none",
};
const rangePickBox: React.CSSProperties = {
  position: "absolute", border: "2px dashed #ffd43b", background: "rgba(255,212,59,0.15)", pointerEvents: "none",
};
