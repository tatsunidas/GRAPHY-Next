/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { installRoiProposalWatcher } from "../viewer/roiProposalWatch";
import { FALLBACK_BOUNDS, getBrushDiameter, setBrushDiameter, stepDiameter, type BrushBounds } from "../viewer/brushSize";
import { resetEditRules } from "../viewer/editRules";
import { dropEdits } from "../viewer/editHistory";
import { MaskReplaceDialog } from "./MaskReplaceDialog";
import type { ExportImageDialogRequest, ExportImageReply, ExportImageRequest, MaskReplaceReply, MaskReplaceRequest, SaveScReply, SaveScRequest } from "./assistantBridge";
import type { RoiOperand } from "../viewer/roiBooleanOps";
import type { MaskReplaceContextResult } from "../viewer/viewerCommands";
import { FUSION_BLENDS, fusionBlendCss, type FusionBlend } from "../viewer/fusionBlend";
import { deselectAllRois, getFreeLineDragMode, isOpenFreehandLine, setFreeLineDragMode } from "../viewer/roiInteriorGrab";
import { clearCrossPoint } from "../viewer/crossPoint";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  fetchStudies,
  fetchSeries,
  fetchInstances,
  bridgeImageJHyperStack,
  type AppStatus,
  type Study,
  type Series,
  type Instance,
  type LutData,
} from "../api";
import { blocksTextSelection } from "./shiftSelect";
import { HttpError } from "../http";
import { fetchStudiesOfNameWithoutId, fetchStudiesOfPatient } from "../patientStudies";
import { SeriesViewer } from "../viewer/SeriesViewer";
import { useToolPanelDefault } from "../viewer/toolPanelDefault";
import { FusionImageViewer } from "../viewer/FusionOverlayViewer";
import { ZERO_ADJUST, isZeroAdjust, type ManualAdjust } from "../viewer/regTransform";
import { registrationToTransform, type RegistrationResult } from "../viewer/regResult";
import {
  acceptRecordForCurrentInput, findRecord, fingerprintFromLayout, upsertRecord,
  type AcceptedDespiteMismatch, type RegistrationRecord, type SeriesRef,
} from "../viewer/registrationRecord";
import { loadRegistrations, saveRegistrations } from "../viewer/registrationPersistence";
import { encodeFramesMp4, fetchAnonMasks, fetchSeriesLayout, fetchViewDicom } from "../api";
import { reconcileSolo, toggleSolo } from "./soloTile";
import { RegistrationPanel } from "./RegistrationPanel";
import { DoseControlBar } from "./DoseControlBar";
import { DoseOverlayViewer, type DoseState } from "../viewer/DoseOverlayViewer";
import { DEFAULT_DOSE_VIEW, type DoseViewSettings } from "../viewer/doseOverlay";
import type { RenderOverlay } from "../viewer/Viewer2D";
import { OverflowRow } from "../viewer/OverflowRow";
import { buildSeriesLayout, type SeriesLayout } from "../viewer/seriesLayout";
import { LutDialog, ColorBar } from "../viewer/LutDialog";
import { loadLutContext } from "../viewer/lutContext";
import { createLutRoiSource2d } from "../viewer/lutRoiHistogram";
import { cache, eventTarget, getEnabledElement, metaData } from "@cornerstonejs/core";
import { Enums as csToolsEnums, annotation as csAnnotation } from "@cornerstonejs/tools";
import {
  runViewerCommand,
  useIsDisplayOnlyTile,
  queryViewerCommand,
  queryViewerTargetInfo,
  registerToolRequestHandler,
} from "../viewer/viewerCommands";
import {
  addPolygonPoint,
  annotationAtClientPoint,
  annotationByUid,
  canEditPoints,
  canSplineFit,
  continuePolyline,
  hasPointAt,
  isOpenPolyline,
  isSplineFitted,
  joinPolylines,
  removePolygonPoint,
  renderAnnotations,
  selectedAnnotations,
  setSplineFitOn,
  toggleSplineFit,
} from "../viewer/roiContourTools";
import { getRoiMaskMeta, subscribeRoiMaskChanged, subscribeRoiMaskStore } from "../viewer/roiMaskStore";
import { subscribeSegmentChanges } from "../viewer/segmentSubscription";
import { markLabelVolume } from "../viewer/labelVolumeOrigin";
import { getLoadedRois, registerRoiCollector, scheduleRoiSave } from "../viewer/roiSaveStore";
import { startSolidAutosave } from "../viewer/roiSolidSync";
import { startMeasureAutosave } from "../viewer/roiMeasureSync";
import { isMaskId, startMaskPersistence } from "../viewer/maskSaveStore";
import { startUnloadFlush } from "../viewer/unloadFlush";
import { collectRoisForPatient, sopOfImageId } from "../viewer/roiRestore";
import { emitRoiReveal, hasRevealSeries } from "../viewer/roiReveal";
import { installRoiRevealReceiver } from "../viewer/roiRevealBridge";
import { installPointHost } from "./pointHost";
import { MaxSectionDialog } from "./MaxSectionDialog";
import { frameOfImageId, sopFromImageId, sourceOfImageId } from "../viewer/imageId";
import { dsaNativeImageId } from "../viewer/dsaLoader";
import { burnedInOf, shownSourcesOf } from "../viewer/shownSources";
import { derivePatientKey } from "../viewer/patientKey";
import { readRois3d, subscribeRois3d } from "../viewer/roiRead3d";
import { getFocusedTile, noteFocusedTile } from "../viewer/focusedTile";
import { VIEW_MODE_KEY, parseViewMode, type ViewMode } from "./viewMode";
import { SCALE_BAR_KEY, parseScaleBarSetting, serializeScaleBarSetting } from "../viewer/valueScaleBar";
import {
  assignPatientColors, patientColorOf, patientInitial, type PatientColor, type PatientColorMap,
} from "./patientColor";
import { placeNear, reconcileOrder, renameInOrder, swapOrder } from "./globalOrder";
import { defaultTargets, ownerTileOf } from "./tileScope";
import { hasClipboardRoi } from "../viewer/roiClipboard";
import { annotationRoiKind } from "../viewer/roiKind";
import { canConvertMeasureToRoi } from "../viewer/measureToRoi";
import { isTextEntryTarget, matchesShortcut } from "../shortcuts/registry";
import { isRoiLocked } from "../viewer/roiLock";
import { installRoiDeleteKey } from "../viewer/roiDelete";
import { RoiSelectionBadge } from "./RoiSelectionBadge";
import { isInsideViewerOverlay } from "../viewer/viewerOverlay";
import { registerMouseCommandHandler, runMouseCommand } from "../viewer/mouseBindings";
import { getSeriesCommands, runSeriesCommand } from "../viewer/seriesCommands";
import { getCachedKeyImages, nextKeySeries, orderSeriesUids, pickKeyInSeries, toggleKeyImage, type KeyImageRef } from "../viewer/keyImageStore";
import { TOOL_IDS } from "../viewer/toolIds";
import { countTool2dUsage } from "../settings/usageFeatures";
import { useAssistantBridge } from "./useAssistantBridge";
import { useWlPresets } from "./wlPresetStore";
import { isSetPreset, normalizeModality, parseFKey, presetLabel, resolveFKey, wlPresetsForModality, type WlFKey } from "./wlPresets";
import { getTileWindows, subscribeTileWindows } from "../viewer/dicomWindows";
import { emitToast, subscribeToast } from "../viewer/toast";
import { composeTileWithAnnotations, cropDataUrl, cropRect, downscaleDataUrl, roiBoundsFromCanvasPoints, visibleRoiCount, type PixelRect } from "../viewer/tileCapture";
import { askCopyWithRoi, CopyImageAskHost } from "./CopyImageAsk";
import { SaveScDialog } from "./SaveScDialog";
import { ImageExportDialog, type ExportSaveResult, type ImageExportMeta, type SeriesSaveResult } from "./ImageExportDialog";
import { createFolderSink, createZipSink, runDicomSeriesExport, runSeriesExport, seriesFolderName, uniqueSopIds, WEB_SERIES_MAX_BYTES, type SeriesCaps, type SeriesSlice } from "../viewer/imageExportSeries";
import { DEFAULT_SELECTION, buildExportBytes, bytesToDataUrl, exportExtension, exportMime, isSyntheticImageId, isUsableWindow, nativePixelSpacing, windowInPixelUnit, type DicomBlock, type DicomDisplay, type DicomTagsBlock, type ExportBlock, type ExportFormat, type ExportSelection, type PixelSource } from "../viewer/imageExport";
import { readModalitySlice } from "../viewer/pixelCalibration";
import { MovieExportDialog, type MovieExportOptions, type MoviePreview, type MovieRunResult } from "./MovieExportDialog";
import { createMovieSink, movieDisplayedId, movieFileName, movieFrameGeometry, movieSizeGuard, evenSlice, movieFrameNames, orientSlice, type MovieBlock, type MovieDirection, type MovieSource } from "../viewer/movieExport";
import { downloadBytes } from "../viewer/xaFrameExport";
import { captureTileSnapshot, type TileSnapshot } from "../viewer/screenCaptureCompose";
import { PrintDialog, type PrintJob } from "../print/PrintDialog";
import { loadPrintKeyImages, renderKeyImage } from "../print/printKeyImages";
import { dataSetOf, fmtPN } from "../viewer/overlayText";
import { imageToWorldCoords } from "../viewer/imageCoords";
import { paintPolygons, polygonsForSources, type MaskStatus } from "./burnMaskPaint";
import { postScreenCapture, screenCaptureDestination, screenCaptureMeta } from "./screenCaptureSave";
import { classifySeriesRenderability, isVideoInstance } from "../viewer/seriesRenderable";
import { subscribeFocusedTile } from "../viewer/focusedTile";
import { SeriesThumb } from "./SeriesThumb";
import { subscribeSeriesRefresh } from "../viewer/viewerRefresh";
import { WandDialog } from "./WandDialog";
import { ScissorsDialog } from "./ScissorsDialog";
import { ThresholdDialog } from "./ThresholdDialog";
import { AiSegPanel } from "../inference/AiSegPanel";
import { SegRevisePanel } from "../inference/SegRevisePanel";
import { FindingsPanel } from "../aifinding/FindingsPanel";
import { useExternalMasks } from "./useExternalMasks";
import { AiGeneratedBadge } from "../inference/aiOrigin";
import { isAiStampedTile, stampDataUrl, stampedCanvasUrl } from "../viewer/aiStamp";
import { ProbabilityPanel } from "../inference/ProbabilityPanel";
import { aiSegHasDraft, getAiSeg, openAiSeg, requestCloseAiSeg } from "../viewer/aiSegSession";
import { LevelSetsDialog } from "./LevelSetsDialog";
import { HistogramDialog } from "./HistogramDialog";
import { ValueInspectorDialog } from "./ValueInspectorDialog";
import { ResampleDialog } from "./ResampleDialog";
import { selectedRoiCenter } from "./selectedRoiCenter";
import { FusionCalcDialog } from "./FusionCalcDialog";
import { initialCalcOp } from "../viewer/fusionCalc";
import { registerFusionShare, type SharedFusion } from "../viewer/fusionShare";
import { knownSpacing } from "../viewer/manualSpacing";
import { isFusionCalcBlend, setFusionMeasure } from "../viewer/fusionMeasureContext";
import { StitchDialog } from "./StitchDialog";
import { FourierDialog } from "./FourierDialog";
import { SUVCalibrationDialog, type SuvSaveContext } from "../viewer/SUVCalibrationDialog";
import { getSuv, subscribeSuvStore, suvForImageId } from "../viewer/suvStore";
import { VIEWER3D_CTX_KEY, parseViewer3dCtx, viewer3dCalChanged, writeViewer3dContext, type Viewer3DCtxLike } from "../viewer3d/viewer3dCtx";
import { adjustedWindowForViewer3d } from "../viewer/autoWindow";
import { TagViewerDialog } from "../mainscreen/TagViewerDialog";
import { ReportEditorDialog } from "../report/ReportEditorDialog";
// H39 を動画タイルでも通すために使う（2D ビューアと同じ器・同じ規則で積む）。
import { buildPluginAnalysisRecord } from "../report/analysisResults";
import { publishAnalysisResult } from "../report/analysisResultStore";
import { TextureDialog } from "../viewer/TextureDialog";
import { FilterImageDialog } from "../viewer/FilterImageDialog";
import { FilterLayerBar, FilterLayerDialog } from "../viewer/FilterLayerDialog";
import { useFilterLayers } from "../viewer/filterLayerStore";
import { layerWindow, singleColorLut } from "../viewer/filterLayers";
import { layerProbeKey } from "../viewer/fusionProbe";
import { WwWlAdjustDialog, type WlTarget } from "./WwWlAdjustDialog";
import type { ToneRender } from "../viewer/toneCurve";
import { voiLutOf } from "../viewer/voiLut";
import { ToneBadge } from "../viewer/ToneBadge";
import { WlPresetDialog } from "./WlPresetDialog";
import { fetchSettings, saveSettings } from "../settings/settingsApi";
import { usePriorCompare } from "./PriorCompare";
import { applyGlobalLabelmapStyle, applyGlobalAnnotationStyle } from "../viewer/cornerstoneSetup";
import { parseAnnotationFont } from "../viewer/annotationFont";
import { parseRoiStatsDisplay, setRoiStatsDisplay } from "../viewer/roiStatsDisplay";
import { setRoiDefaultName } from "../viewer/roiDefaultName";
import { installRoiStatsWatcher, invalidateAllRoiStats } from "../viewer/roiStatsStore";
import { subscribeXaCalibration } from "../viewer/xaCalibrationProvider";
import { installRoiStatsDisplayWatcher } from "../viewer/roiStatsTextBox";
import { Viewer2DToolbar, type ViewerActions } from "./Viewer2DToolbar";
import {
  estimatePluginVolume,
  loadPluginVolume,
  registerPluginVolumes,
} from "../plugins/pluginVolumeApi";
import { projectPluginPoints, resamplePluginVolume } from "../plugins/pluginResample";
import { readXaSeriesFrame, readXaSeriesInfo } from "../plugins/pluginXaSeriesApi";
import { openCurvedMprFromPlugin } from "../plugins/pluginCurvedMprApi";
import { openViewer3dFromPlugin } from "../plugins/pluginViewer3dApi";
import {
  commitRtDoseExport,
  commitSegExport,
  prepareRtDoseExport,
  prepareSegExport,
} from "../plugins/pluginExportApi";
import { emitDbChanged } from "../dbEvents";
import { invalidPdfDocument } from "../viewer/pdfDocument";
import { PluginSaveConfirmDialog, type PluginSaveRequest } from "./PluginSaveConfirmDialog";
import { Viewer2DMenuBar } from "./Viewer2DMenuBar";
import { HangingProtocolApplyDialog, type HangingApplyChoice } from "./HangingProtocolApplyDialog";
import { HangingProtocolManageDialog } from "./HangingProtocolManageDialog";
import { autoApplyDecision, chooseAutoProtocol, extractProtocols, isAutoApplyOn } from "./hangingProtocolStore";
import { downloadText } from "../radiomics/downloadText";
import { HangingProtocolSaveDialog } from "./HangingProtocolSaveDialog";
import type { DraftTile } from "./hangingDraft";
import { canApplyHanging, orderAfterApply, restoreSnapshot, takeSnapshot, type HangingSnapshot } from "./hangingApply";
import { RoiManagerPanel } from "./RoiManagerPanel";
import { RoiTransferDialog, type RoiTransferCandidate } from "./RoiTransferDialog";
import { GLAM_CTX_KEY } from "../radiomics/GlamAnalysisScreen";
import { ROI_FEATURE_CTX_KEY } from "../radiomics/RoiFeatureScreen";
import { useI18n } from "../i18n/i18n";
import { OpenRangeDialog } from "./OpenRangeDialog";
import { OpenConcatDialog, seriesShortLabel, type ConcatPick } from "./OpenConcatDialog";
import { LEFT_PANEL_OPEN_KEY, parseLeftPanelOpen, tileListLabel } from "./leftPanel";
import { concatTileId, tileIdFor, type ConcatOpened, type ZRange } from "../viewer/virtualLayout";
import { phaseLaunchContext } from "../viewer/temporalConcat";
import { concatFailureMessage, resolveConcatStack } from "../viewer/concatVolume";
import { desktop } from "../desktopBridge";
import { openVirtualEndo } from "../virtualendo/virtualEndoCtx";
import { launchViewer3dPhases } from "../viewer/openPhases";
import { studyUidsOfTiles, useStudyInUse } from "../retention/useStudyInUse";
import { closeAllPluginWindows } from "../plugins/pluginWindowApi";
import { mountSeriesPanel, closeAllSeriesPanels, PluginSeriesPanels } from "../plugins/pluginSeriesPanelApi";
import { formatDateTime, formatDicomDate, useDateFormat } from "../i18n/dateFormat";
import { removedTransient, type TransientOpened } from "../viewer/transientSeries";
import { finishTransient, onTransientDim, openTransientTile, type TransientTileInit } from "./openTransientTile";

// ── 型定義 ────────────────────────────────────────────────────

/** Fusion オーバーレイ情報。センタードロップで設定される。 */
interface FusionOverlay {
  study: Study;
  series: Series;
  instances: Instance[];
  opacity: number; // 0.0 – 1.0
  /** 重ね方（表示上の合成）。未指定は通常。保存しない。 */
  blend?: FusionBlend;
  /** ドロップ元タイルで表示中だった C/T。fusion オーバーレイの初期 C/T に使う（無ければ 0）。 */
  initialC?: number;
  initialT?: number;
  /** ドロップ元タイルで適用中だった LUT。fusion オーバーレイの初期 LUT に引き継ぐ（無ければグレースケール）。 */
  initialLut?: LutData | null;
}

/** 右クリックとみなす、押下位置からの最大移動量（px）。これを超えたら右ドラッグ（Zoom）。 */
const RIGHT_CLICK_SLOP_PX = 4;

interface Tile {
  id: string;        // `${studyUid}|${seriesUid}`
  study: Study;
  series: Series;
  instances: Instance[];
  syncEnabled: boolean; // シリーズ Sync 参加フラグ
  fusion?: FusionOverlay; // Fusion オーバーレイ（設定時）
  /** 範囲つきで開いたタイル（シリーズの一部だけ）。無ければ全体。 */
  range?: ZRange;
  /**
   * 連結して開いたタイル（複数シリーズを開くときだけ 1 本につなぐ）。`study`/`series` は先頭の部分（代表）、
   * `instances` は全部分の和集合。単一シリーズ前提の操作は {@link isVirtualTile} で無効にする。
   */
  concat?: ConcatOpened;
  /**
   * プラグインが計算した値の画像を開いた一時タイル（`host.openTransientSeries`）。保管庫に無いので `instances` は空、
   * `series` は合成（UID・説明）。単一シリーズ前提の操作は {@link isVirtualTile} で無効にする。
   */
  transient?: TransientOpened;
}

/**
 * 保管庫の 1 シリーズに対応しないタイルか（連結・一時）。`tile.series` / `tile.instances` を単一の実シリーズとして
 * 読む操作（3D・MPR・解析ダイアログ・保存など）は、これが true のとき使わない。
 */
const isVirtualTile = (tile: Pick<Tile, "concat" | "transient">) => !!tile.concat || !!tile.transient;
/** {@link isVirtualTile} のとき出す通知の i18n キー（連結と一時で理由が違う）。 */
const virtualDisabledKey = (tile: Pick<Tile, "transient">) =>
  tile.transient ? "series.transient.disabled" : "series.concat.disabled";

/** 一時タイル（保管庫に無い）を参照にした保存・読み出しの拒否理由。 */
const TRANSIENT_REF_ERROR =
  "transient-reference: the reference is a temporary series computed by a plugin and is not stored; use the original series";

/**
 * 連結したタイルを MPR・3D・Slicer の窓で開く。窓を開く前に連結の列を作ってみて、隙間・格子の違いなどで
 * ボリュームにできないなら理由を出して開かない（窓だけ開いて空になるのを避ける）。
 */
async function openConcatWindow(
  opened: ConcatOpened,
  mode: "standalone" | "web",
  view: "mpr" | "viewer3d" | "slicer",
  extra: Record<string, unknown>,
  t: (key: string, vars?: Record<string, string | number>) => string,
  notify: (msg: string) => void,
): Promise<void> {
  const r = await resolveConcatStack(opened.parts, mode);
  if (!r.ok) { notify(concatFailureMessage(r, t)); return; }
  const first = opened.parts[0];
  const ctx = { study: first.study, series: first.series, concat: { parts: opened.parts, labels: opened.labels }, ...extra, ts: Date.now() };
  localStorage.setItem(`graphy-${view}-ctx`, JSON.stringify(ctx));
  const d = desktop();
  if (d?.openViewer) void d.openViewer(view);
  else window.open(`${window.location.pathname}#${view}`, `graphy-${view}`);
}

/** 全患者モードで TileGrid に渡す仮の「患者」の鍵。実在の患者の鍵とは衝突しない。この鍵で患者を引く処理は無い（持ち主は各タイルの study から引く）。 */
const GLOBAL_KEY = "\u0000global";

interface PatientSession {
  patientKey: string; // patientId || patientName || studyUid（同一患者判定キー）
  patientId: string;
  patientName: string;
  tiles: Tile[];
  gridCols: number;   // 0 = 自動（ceil(√N)）、>0 = 手動指定列数
  gridRows: number;   // 0 = 自動（列数から行が流れる）、>0 = 手動指定行数（Row×Col 固定レイアウト）
  /** ヘッダのダブルクリックで単独表示にしているタイルの ID。行×列・順序は書き換えない（soloTile.ts）。 */
  soloTileId?: string | null;
}

/** ハンギングプロトコルの操作。配置の写しはタブの切り替えをまたぐので、状態は画面側が持つ。 */
interface HangingControls {
  /** 適用できない状態（全患者の表示に複数の患者）。 */
  blocked: boolean;
  open: (study: Study) => void;
  undo: () => void;
  manage: () => void;
  canUndo: boolean;
  /** 画面に並んでいるタイルから規則を作って保存する。 */
  saveCurrent: (study: Study, tiles: readonly Tile[], grid: { rows: number; cols: number }) => void;
}

/** localStorage に保存するコンテキスト形式。MainScreen が書き込み、Viewer が読む。 */
interface ViewerContext {
  study: Study;
  series?: Series;
  ts: number; // 同一コンテキストの二重適用を防ぐタイムスタンプ
}

/**
 * DnD ペイロード。同一ウィンドウ内転送のみのため、モジュールスコープ変数で保持する。
 * (dataTransfer は文字列しか運べないため、オブジェクト参照をここに保存する。)
 */
type DragPayload =
  | { type: "series"; study: Study; series: Series; label: string }
  | { type: "tile"; patientKey: string; tileId: string };

// ── モジュールレベル DnD 状態 ──────────────────────────────────

// ウィンドウ内 DnD（タイル並び替え / Fusion）のペイロード。
// 外部へのドラッグ保存は Electron ネイティブドラッグ（startTileDrag）で行うため、
// ここはウィンドウ内転送専用。
let _dragPayload: DragPayload | null = null;

function _resetDragState(): void {
  _dragPayload = null;
}

// ── ユーティリティ ────────────────────────────────────────────

function autoTileCols(n: number): number {
  if (n <= 1) return 1;
  return Math.ceil(Math.sqrt(n));
}

/**
 * タイルコンテナ上のカーソル位置からドロップゾーンを判定する。
 *
 * 左 25%  → "before"（手前に挿入）
 * 右 25%  → "after"（後ろに挿入）
 * 中央 50% → "center"（Fusion オーバーレイ）
 */
function getDropZone(e: React.DragEvent<HTMLElement>): "before" | "after" | "center" | "none" {
  const rect = e.currentTarget.getBoundingClientRect();
  const x = (e.clientX - rect.left) / rect.width;
  if (x < 0.25) return "before";
  if (x > 0.75) return "after";
  return "center";
}

const IMAGE_EXPORT_KEY = "imageExport.last";

/** 前回の選択（患者に依らない項目だけ）を設定ストアに 1 キーで持つ。壊れた値は捨てて既定に戻す。 */
function serializeLastSelection(s: ExportSelection): string {
  // 形式 DICOM は次回の既定にしない（患者名・ID を含むヘッダのまま出る形式なので、毎回選んでもらう）。
  return JSON.stringify({ content: s.content, format: s.format === "dicom" ? undefined : s.format, quality: s.quality, scale: s.scale, include: s.include, dicomDisplay: s.dicomDisplay });
}
function parseLastSelection(raw: string | undefined): Partial<ExportSelection> | null {
  if (!raw) return null;
  try {
    const o = JSON.parse(raw) as Partial<ExportSelection>;
    const content = ["screen", "pixels", "values"].includes(o.content as string) ? o.content : undefined;
    const format = ["png", "jpeg", "tiff"].includes(o.format as string) ? o.format : undefined;
    const dicomDisplay = o.dicomDisplay === "keep" ? "keep" : "tags";
    return { ...DEFAULT_SELECTION, ...(content ? { content } : {}), ...(format ? { format } : {}), dicomDisplay,
      quality: Number.isFinite(o.quality) ? o.quality! : DEFAULT_SELECTION.quality,
      scale: Number.isFinite(o.scale) ? o.scale! : 1,
      include: { ...DEFAULT_SELECTION.include, ...(o.include ?? {}) } };
  } catch {
    return null;
  }
}

/** アシスタントへ添える表示画像の長辺（px）。暫定値（実モデルで見直す）。 */
const ASSISTANT_IMAGE_MAX_EDGE = 1024;

/**
 * 指定タイルの canvas から PNG dataURL を取得する。
 * Cornerstone3D の canvas の toDataURL。失敗（取れない）なら null。
 * ドラッグ保存・コピーが使う。書き出し窓は、開いた時点の写し（captureTileSnapshot）を使う。
 */
function captureTileDataUrl(tileId: string): string | null {
  const el = document.querySelector(`[data-tile-id="${CSS.escape(tileId)}"]`);
  const canvas = el?.querySelector("canvas") as HTMLCanvasElement | null;
  if (!canvas) {
    console.warn("[Capture] canvas not found in tile", tileId);
    return null;
  }
  try {
    return isAiStampedTile(el) ? stampedCanvasUrl(canvas) : canvas.toDataURL("image/png");
  } catch (err) {
    console.error("[Capture] toDataURL failed:", err);
    return null;
  }
}

/** タイルの Cornerstone の要素（canvas と注釈の `.svg-layer` を持つ）。 */
function tileViewportElement(tileId: string): HTMLDivElement | null {
  const el = document.querySelector(`[data-tile-id="${CSS.escape(tileId)}"]`);
  return (el?.querySelector(".viewport-element")?.parentElement as HTMLDivElement | null) ?? null;
}

/** タイルの表示中の画像に描かれている ROI の数。 */
function tileVisibleRoiCount(tileId: string): number {
  const element = tileViewportElement(tileId);
  if (!element) return 0;
  const vp = getEnabledElement(element)?.viewport as { getCurrentImageId?: () => string } | undefined;
  return visibleRoiCount(
    csAnnotation.state.getAllAnnotations(),
    vp?.getCurrentImageId?.(),
    (uid) => csAnnotation.visibility.isAnnotationVisible(uid) ?? true,
  );
}

/**
 * 表示中の画像に属し、可視で、**選択中**の ROI の点列（handles.points と輪郭の polyline）を canvas 座標（CSS px）で返す。
 * アシスタントの添付を ROI の外接矩形で切り出すのに使う（読み取りだけ。選択・表示は変えない）。
 */
function selectedRoiCanvasPoints(tileId: string): number[][][] {
  const element = tileViewportElement(tileId);
  const vp = element ? (getEnabledElement(element)?.viewport as unknown as { getCurrentImageId?: () => string; worldToCanvas?: (p: number[]) => number[] } | undefined) : undefined;
  const cur = vp?.getCurrentImageId?.();
  if (!vp || !cur || !vp.worldToCanvas) return [];
  const selected = new Set<string>(csAnnotation.selection.getAnnotationsSelected() ?? []);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (csAnnotation.state.getAllAnnotations() as any[])
    .filter((a) => selected.has(String(a?.annotationUID)) && a?.metadata?.referencedImageId === cur && a?.isVisible !== false && (csAnnotation.visibility.isAnnotationVisible(String(a?.annotationUID)) ?? true))
    .map((a) => [...((a?.data?.handles?.points ?? []) as number[][]), ...((a?.data?.contour?.polyline ?? []) as number[][])].map((w) => Array.from(vp.worldToCanvas!(w))));
}

/** 指定タイルの画像（PNG の dataURL）。withRoi なら ROI の線と計測の文字を重ねる（四隅の文字は含まない）。コピーとアシスタントの添付が共用する。 */
async function captureTileImage(tileId: string, withRoi: boolean): Promise<string | null> {
  const url = captureTileDataUrl(tileId);
  if (!url || !withRoi) return url;
  const element = tileViewportElement(tileId);
  const canvas = element?.querySelector("canvas") as HTMLCanvasElement | null;
  const svg = element?.querySelector(".svg-layer") as SVGSVGElement | null;
  if (!canvas || !svg) return null;
  return composeTileWithAnnotations(canvas, svg)
    .then((u) => (u && isAiStampedTile(element) ? stampDataUrl(u) : u))
    .catch(() => null);
}

/**
 * タイルの写し（`url`）に焼き込みマスクを塗る。マスクの取得や座標の変換に失敗したら `not-applied`
 * （塗れたと扱わない。確認の窓が、そのまま送られることを知らせる）。
 */
async function paintBurnMask(
  tileId: string,
  url: string,
  seriesUid: string | undefined,
): Promise<{ url: string; status: MaskStatus; burnedIn: boolean; burnedInUnknown: boolean; sop: string | null; sopClass: string | null; frame: number | null }> {
  const element = tileViewportElement(tileId);
  const vp = element
    ? (getEnabledElement(element)?.viewport as unknown as { getCurrentImageId?: () => string; worldToCanvas?: (p: number[]) => number[] } | undefined)
    : undefined;
  const imageId = vp?.getCurrentImageId?.();
  // マスクは元のファイルの SOP とフレームで指す。差分（DSA）の表示は、元の画像で判定する
  const shown = imageId ? sourceOfImageId(dsaNativeImageId(imageId) ?? imageId) : null;
  const sop = shown?.sop ?? (imageId ? sopOfImageId(imageId) : null);
  // 合成した表示（厚みスライス・差分・断面の切り替え）は、元の画像で判定する
  const burned = imageId ? await burnedInOf(imageId) : "unknown";
  const sopClass = imageId ? String(dataSetOf(imageId)?.string?.("x00080016") ?? "") || null : null;
  const frame = imageId ? frameOfImageId(dsaNativeImageId(imageId) ?? imageId) : null;
  const result = (status: MaskStatus, painted = url) => ({ url: painted, status, burnedIn: burned === true, burnedInUnknown: burned === "unknown", sop, sopClass, frame });
  if (!seriesUid) return result("not-applied");
  try {
    const mask = (await fetchAnonMasks([seriesUid])).find((m) => m.seriesUid === seriesUid);
    if (!mask) return result("none");
    const sources = imageId ? shownSourcesOf(imageId) : { kind: "file" as const, ids: [] };
    const polygons = polygonsForSources(
      mask,
      sources.kind,
      sources.ids.map((id) => ({ ...sourceOfImageId(id), metadataSop: sopOfImageId(id) })),
    );
    if (polygons === null) return result("not-applied");
    if (polygons.length === 0) return result("none");
    const canvas = element?.querySelector("canvas") as HTMLCanvasElement | null;
    if (!imageId || !vp?.worldToCanvas || !canvas?.clientWidth) return result("not-applied");
    const scale = canvas.width / canvas.clientWidth;
    const painted = await paintPolygons(url, polygons, (x, y) => {
      const [cx, cy] = vp.worldToCanvas!(Array.from(imageToWorldCoords(imageId, [x, y])));
      return [cx * scale, cy * scale];
    });
    return painted ? result("masked", painted) : result("not-applied");
  } catch (err) {
    console.warn("[Assistant] burn-in mask not applied:", err);
    return result("not-applied");
  }
}

/** 保存用に、表示中のタイルをいまの見えのまま固定して撮る（シネ中でも、プレビュー・保存・参照が同じ 1 枚になる）。 */
function snapshotTile(tileId: string, modality: string | null | undefined): TileSnapshot | null {
  const element = tileViewportElement(tileId);
  return element ? captureTileSnapshot(element, { modality, roiCount: tileVisibleRoiCount(tileId) }) : null;
}

/** 指定タイルの画像をクリップボードへコピーする。withRoi なら ROI の線と計測の文字を重ねる（四隅の文字は含まない）。 */
async function copyTileImage(tileId: string, withRoi: boolean): Promise<boolean> {
  const url = await captureTileImage(tileId, withRoi);
  if (!url) return false;
  const copy = desktop()?.copyImage;
  if (copy) return copy(url).catch(() => false);
  try {
    const blob = await (await fetch(url)).blob();
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
    return true;
  } catch {
    return false;
  }
}

/** 📋 とメニューの「画像をコピー」。表示中の画像に ROI があれば、含めるかを聞く。 */
async function copyTileImageAsking(tileId: string, t: (k: string) => string): Promise<void> {
  let withRoi = false;
  if (tileVisibleRoiCount(tileId) > 0) {
    const choice = await askCopyWithRoi();
    if (choice === "cancel") return;
    withRoi = choice === "roi";
  }
  const ok = await copyTileImage(tileId, withRoi);
  emitToast(t(!ok ? "viewer2d.copyImageFailed" : withRoi ? "viewer2d.copyImageDoneWithRoi" : "viewer2d.copyImageDone"));
}

/**
 * タイル画像を外部（デスクトップ/他アプリ）へネイティブドラッグする。
 * Electron では本物のファイルドラッグになり、禁止カーソルが出ず、
 * ドロップ先に実 PNG ファイルが作成される。standalone(Electron) 専用。
 */
function startTileDrag(e: React.DragEvent, tileId: string, label: string): void {
  const startDrag = desktop()?.startDrag;
  if (!startDrag) return; // web: ネイティブドラッグ不可（HTML5 DnD のまま）
  const url = captureTileDataUrl(tileId);
  if (!url) return;
  // HTML5 ドラッグをキャンセルし、OS ネイティブドラッグに引き継ぐ。
  e.preventDefault();
  const safe = label.replace(/[^\w.\-]+/g, "_") || "image";
  startDrag(url, `${safe}.png`);
}

/** DnD ゴースト要素を生成して dataTransfer に設定する。呼び出し後すぐに DOM から除去。 */
function setGhostImage(e: React.DragEvent, label: string): void {
  const ghost = document.createElement("div");
  ghost.textContent = label;
  ghost.style.cssText =
    "position:fixed;left:-9999px;top:-9999px;padding:4px 10px;" +
    "background:#1a4a80;color:#fff;border-radius:4px;font-size:12px;" +
    "white-space:nowrap;pointer-events:none;";
  document.body.appendChild(ghost);
  e.dataTransfer.setDragImage(ghost, 0, 0);
  requestAnimationFrame(() => document.body.removeChild(ghost));
}

// ── メインコンポーネント ───────────────────────────────────────

/**
 * 2D Viewer 画面（マルチ患者・マルチスタディ・タイルビュー）。
 *
 * コンテキスト受け渡し（localStorage）：
 *   - MainScreen が "graphy-viewer-ctx" に { study, series?, ts } を書き込んでからビューアを開く
 *   - 新規ウィンドウ: マウント時に localStorage を読み取り適用
 *   - 既存ウィンドウ: storage イベントでリアルタイム検知・適用
 *
 * 患者ごとタブ管理：
 *   - 同一患者の別スタディ → 既存タブのタイルをクリアして新シリーズで置き換え
 *   - 未開患者 → 新しい患者タブを追加
 */
/**
 * backend の `*SrWriter` が入れる `SeriesDescription`。**確認ダイアログに出す文字列を
 * 実際に保存されるものと一致させる**ため、ここに写しを持つ（違うものを見せて同意を取らない）。
 */
const ANGIO_SR_DESCRIPTION: Record<"qca" | "qlv" | "qca3d", string> = {
  qca: "QCA",
  qlv: "QLV",
  qca3d: "QCA 3D",
};

/**
 * `getAngioReportFeatures` が返す、アンギオのレポート出力の拡張。**実装が無い欄を名乗らない**
 * （backend が受ける `qca.lesions`、レポートが受ける `analysis.tables` に対応する）。
 */
const ANGIO_REPORT_FEATURES: readonly string[] = ["qca.lesions", "analysis.tables"];

/** ツールの切り替えキー（`shortcuts/registry.ts` の id）と、選ぶツール。 */
const TOOL_KEYS: ReadonlyArray<readonly [string, string]> = [
  ["tool-wl", TOOL_IDS.windowLevel],
  ["tool-pan", TOOL_IDS.pan],
  ["tool-zoom", TOOL_IDS.zoom],
  ["tool-length", TOOL_IDS.length],
  ["tool-angle", TOOL_IDS.angle],
  ["tool-roi-rect", TOOL_IDS.rect],
  ["tool-roi-ellipse", TOOL_IDS.ellipse],
  ["tool-roi-range", TOOL_IDS.roiRange],
];

export function Viewer2DScreen({ status }: { status: AppStatus | null }) {
  const { t } = useI18n();
  const mode = status?.mode === "standalone" ? "standalone" : "web";
  const isDemo = status?.demo === true;

  const [patients, setPatients] = useState<PatientSession[]>([]);
  const [activeKey, setActiveKey] = useState<string>("");

  // タイルの見せ方（全患者 / 患者タブ）。選んだ状態は保存する。読み書きできなければ既定（全患者）のまま。
  const [viewMode, setViewMode] = useState<ViewMode>(() => {
    try { return parseViewMode(localStorage.getItem(VIEW_MODE_KEY)); } catch { return "global"; }
  });
  const isGlobal = viewMode === "global";
  const changeViewMode = (m: ViewMode) => {
    setViewMode(m);
    try { localStorage.setItem(VIEW_MODE_KEY, m); } catch { /* 保存できなくても今回は切り替える */ }
  };

  // 左ツリー用: コンテキストから自動設定される患者ID・スタディUID。
  const [initialPatientId, setInitialPatientId] = useState<string | null>(null);
  const [initialStudyUid, setInitialStudyUid] = useState<string | null>(null);
  /**
   * 🔴 **PatientID が空のデータがある**（実データ CASE01 LAD / CASE02 LCx は空）。
   * ID だけを頼りにすると左ツリーが黙って空になるので、患者名も渡して代わりに引けるようにする。
   */
  const [initialPatientName, setInitialPatientName] = useState<string | null>(null);

  // 処理済みコンテキストのタイムスタンプ（二重適用防止）。
  const processedCtxTs = useRef(0);

  // activeKey が空で患者が存在するとき、先頭患者を自動選択。
  useEffect(() => {
    if (!activeKey && patients.length > 0) {
      setActiveKey(patients[0].patientKey);
    }
  }, [patients, activeKey]);

  // ── タイル操作 ────────────────────────────────────────────

  const addTile = useCallback(async (study: Study, series: Series, range?: ZRange) => {
    const tileId = tileIdFor(study.studyInstanceUid, series.seriesInstanceUid, range);
    const pKey = derivePatientKey(study);

    let instances: Instance[] = [];
    try {
      instances = await fetchInstances(study.studyInstanceUid, series.seriesInstanceUid);
    } catch {
      /* インスタンス取得失敗時も空で追加 */
    }
    // ピクセルを持たない SOP クラス（RTSTRUCT / SR / PR …）はタイルにしない。
    // 以前は開こうとして Cornerstone が "The pixel data is missing" で reject し、
    // コンソールに未処理例外が出るだけでユーザーには何も起きていないように見えていた。
    // 判定は取得できたインスタンスの SOP クラス優先、無ければシリーズの値（web は SOP クラスが無い）。
    const kind = classifySeriesRenderability({
      sopClassUid: instances[0]?.sopClassUid ?? series.sopClassUid,
      modality: series.modality,
    });
    if (!kind.renderable) {
      emitToast(kind.kind === "RT Dose" ? t("rtdose.openAsOverlay") : t("series.nonImage", { kind: kind.kind ?? "" }));
      return;
    }
    const tile: Tile = { id: tileId, study, series, instances, syncEnabled: false, ...(range ? { range } : {}) };

    setPatients((prev) => {
      const idx = prev.findIndex((p) => p.patientKey === pKey);
      if (idx >= 0) {
        if (prev[idx].tiles.some((t) => t.id === tileId)) return prev; // 重複スキップ
        const updated = [...prev];
        updated[idx] = { ...prev[idx], tiles: [...prev[idx].tiles, tile], soloTileId: null };
        return updated;
      }
      return [
        ...prev,
        {
          patientKey: pKey,
          patientId: study.patientId,
          patientName: study.patientName ?? "",
          tiles: [tile],
          gridCols: 0,
          gridRows: 0,
        },
      ];
    });
    setActiveKey(pKey);
  }, []);

  /** 連結タイルを追加する。各シリーズのレイアウトは連結ダイアログで取得・連結済み。 */
  const addConcatTile = useCallback(async (opened: ConcatOpened) => {
    // 時間方向は並び（時相の順）が意味を持つので、ダイアログで決めた順（opened.parts）から ID を作る。
    const picks = opened.parts;
    const tileId = concatTileId(picks.map((p) => ({ study: p.study.studyInstanceUid, series: p.series.seriesInstanceUid })), opened.axis ?? "z");
    const first = picks[0];
    const pKey = derivePatientKey(first.study);
    let instances: Instance[] = [];
    try {
      const lists = await Promise.all(picks.map((p) => fetchInstances(p.study.studyInstanceUid, p.series.seriesInstanceUid)));
      instances = lists.flat();
    } catch {
      /* 取得失敗時は空で追加（レイアウトは連結済みなので表示はできる） */
    }
    const tile: Tile = {
      id: tileId, study: first.study, series: first.series, instances, syncEnabled: false, concat: opened,
    };
    setPatients((prev) => {
      const idx = prev.findIndex((pp) => pp.patientKey === pKey);
      if (idx >= 0) {
        if (prev[idx].tiles.some((tl) => tl.id === tileId)) return prev;
        const updated = [...prev];
        updated[idx] = { ...prev[idx], tiles: [...prev[idx].tiles, tile], soloTileId: null };
        return updated;
      }
      return [
        ...prev,
        {
          patientKey: pKey,
          patientId: first.study.patientId,
          patientName: first.study.patientName ?? "",
          tiles: [tile],
          gridCols: 0,
          gridRows: 0,
        },
      ];
    });
    setActiveKey(pKey);
  }, []);

  /** プラグインの一時タイルを追加する。参照タイルと同じ患者のタイル列の末尾へ（連結タイルと同じ追加の仕方）。 */
  const addTransientTile = useCallback((init: TransientTileInit) => {
    const tile: Tile = init;
    const pKey = derivePatientKey(tile.study);
    setPatients((prev) => {
      const idx = prev.findIndex((pp) => pp.patientKey === pKey);
      if (idx >= 0) {
        const updated = [...prev];
        updated[idx] = { ...prev[idx], tiles: [...prev[idx].tiles, tile], soloTileId: null };
        return updated;
      }
      return [
        ...prev,
        { patientKey: pKey, patientId: tile.study.patientId, patientName: tile.study.patientName ?? "", tiles: [tile], gridCols: 0, gridRows: 0 },
      ];
    });
  }, []);

  /** 同一患者のタイルをクリアして新しい1枚で置き換える（別スタディを開く場合）。 */
  const replacePatientTiles = useCallback(async (patientKey: string, study: Study, series: Series) => {
    const tileId = `${study.studyInstanceUid}|${series.seriesInstanceUid}`;
    let instances: Instance[] = [];
    try {
      instances = await fetchInstances(study.studyInstanceUid, series.seriesInstanceUid);
    } catch {}
    const tile: Tile = { id: tileId, study, series, instances, syncEnabled: false };
    setPatients((prev) =>
      prev.map((p) => (p.patientKey === patientKey ? { ...p, tiles: [tile] } : p)),
    );
  }, []);

  // 一時タイルの後始末。× で閉じる・患者を閉じる・タイルの置き換え・画面を閉じる、のどれでも `patients` から消えるので、
  // 差分を 1 か所で見る（スタック解放・ROI 削除・プラグインへの通知を、どの経路でも 1 度だけ行う）。
  const prevTilesRef = useRef<Tile[]>([]);
  useEffect(() => {
    const next = patients.flatMap((p) => p.tiles);
    for (const tr of removedTransient(prevTilesRef.current, next)) finishTransient(tr);
    prevTilesRef.current = next;
  }, [patients]);
  useEffect(() => () => {
    for (const tl of prevTilesRef.current) if (tl.transient) finishTransient(tl.transient);
    prevTilesRef.current = [];
  }, []);

  // 閉じたシリーズの編集は、戻し先が画面に無いので履歴から捨てる。
  const openSeriesRef = useRef(new Set<string>());
  useEffect(() => {
    const open = new Set(patients.flatMap((p) => p.tiles.map((t) => t.series.seriesInstanceUid)));
    const closed = new Set([...openSeriesRef.current].filter((uid) => !open.has(uid)));
    openSeriesRef.current = open;
    if (closed.size) dropEdits((e) => !!e.seriesUid && closed.has(e.seriesUid));
  }, [patients]);

  const removeTile = (patientKey: string, tileId: string) => {
    // AI 分割の指定先を閉じるときは、確定していないマスクがあれば先に確認する
    if (getAiSeg().target?.tileId === tileId && aiSegHasDraft()) {
      requestCloseAiSeg(() => removeTile(patientKey, tileId));
      return;
    }
    setPatients((prev) => {
      const idx = prev.findIndex((p) => p.patientKey === patientKey);
      if (idx < 0) return prev;
      const nextTiles = prev[idx].tiles.filter((t) => t.id !== tileId);
      if (nextTiles.length === 0) {
        const next = prev.filter((p) => p.patientKey !== patientKey);
        setActiveKey((key) => (key === patientKey ? (next[0]?.patientKey ?? "") : key));
        return next;
      }
      const updated = [...prev];
      updated[idx] = { ...prev[idx], tiles: nextTiles, soloTileId: null };
      return updated;
    });
  };

  const removePatient = (patientKey: string) => {
    const aiTile = getAiSeg().target?.tileId;
    if (aiSegHasDraft() && patients.some((p) => p.patientKey === patientKey && p.tiles.some((tl) => tl.id === aiTile))) {
      requestCloseAiSeg(() => removePatient(patientKey));
      return;
    }
    setPatients((prev) => {
      const next = prev.filter((p) => p.patientKey !== patientKey);
      setActiveKey((key) => (key === patientKey ? (next[0]?.patientKey ?? "") : key));
      return next;
    });
  };

  // Row×Col レイアウト設定（rows/cols とも 0=自動）。列のみ指定はツールバー用に rows=0 で呼ぶ。
  const setPatientGrid = (patientKey: string, rows: number, cols: number) => {
    setPatients((prev) =>
      prev.map((p) =>
        p.patientKey === patientKey
          ? { ...p, gridRows: Math.max(0, Math.floor(rows)), gridCols: Math.max(0, Math.floor(cols)), soloTileId: null }
          : p,
      ),
    );
  };

  /** タイルヘッダのダブルクリック: 単独表示（1 枚）⇔ 通常表示。 */
  const toggleTileSolo = (patientKey: string, tileId: string) => {
    setPatients((prev) =>
      prev.map((p) =>
        p.patientKey === patientKey
          ? { ...p, soloTileId: toggleSolo(reconcileSolo(p.soloTileId, p.tiles.map((tl) => tl.id)), tileId, p.tiles.length) }
          : p,
      ),
    );
  };

  /** 対象タイルの前後に新しいシリーズタイルを挿入する（DnD 四隅ドロップ）。 */
  const insertAdjacentTile = useCallback(async (
    patientKey: string,
    targetTileId: string,
    before: boolean,
    study: Study,
    series: Series,
  ) => {
    const newId = `${study.studyInstanceUid}|${series.seriesInstanceUid}`;
    let instances: Instance[] = [];
    try {
      instances = await fetchInstances(study.studyInstanceUid, series.seriesInstanceUid);
    } catch {}
    const tile: Tile = { id: newId, study, series, instances, syncEnabled: false };

    setPatients((prev) =>
      prev.map((p) => {
        if (p.patientKey !== patientKey) return p;
        if (p.tiles.some((t) => t.id === newId)) return p; // 重複スキップ
        const idx = p.tiles.findIndex((t) => t.id === targetTileId);
        if (idx < 0) return { ...p, tiles: [...p.tiles, tile], soloTileId: null };
        const next = [...p.tiles];
        next.splice(before ? idx : idx + 1, 0, tile);
        return { ...p, tiles: next, soloTileId: null };
      }),
    );
    setActiveKey(patientKey);
  }, []);

  /** 同一患者内のタイルを配列上で入れ替える（DnD ヘッダードラッグによる並び替え）。 */
  const swapTiles = useCallback((patientKey: string, fromId: string, toId: string) => {
    setPatients((prev) =>
      prev.map((p) => {
        if (p.patientKey !== patientKey) return p;
        const tiles = [...p.tiles];
        const fi = tiles.findIndex((t) => t.id === fromId);
        const ti = tiles.findIndex((t) => t.id === toId);
        if (fi < 0 || ti < 0 || fi === ti) return p;
        [tiles[fi], tiles[ti]] = [tiles[ti], tiles[fi]];
        return { ...p, tiles };
      }),
    );
  }, []);

  /** タイルのシリーズ Sync 参加フラグを切り替える。 */
  const setTileSync = useCallback((patientKey: string, tileId: string, enabled: boolean) => {
    // 同期は実シリーズの座標・スライス番号が前提。一時タイルを混ぜると別の画像の位置へ飛ぶ。
    if (enabled && patientsRef.current.some((p) => p.tiles.some((tl) => tl.id === tileId && tl.transient))) {
      emitToast(t("series.transient.disabled"));
      return;
    }
    setPatients((prev) =>
      prev.map((p) => {
        if (p.patientKey !== patientKey) return p;
        return { ...p, tiles: p.tiles.map((t) => (t.id === tileId ? { ...t, syncEnabled: enabled } : t)) };
      }),
    );
  }, []);

  /** 開いているタイルの範囲を変える（undefined で全体）。ID が変わるので同じ ID が既にあれば何もしない。 */
  const setTileRange = useCallback((patientKey: string, tileId: string, range: ZRange | undefined) => {
    setPatients((prev) =>
      prev.map((p) => {
        if (p.patientKey !== patientKey) return p;
        const cur = p.tiles.find((tl) => tl.id === tileId);
        if (!cur) return p;
        const newId = tileIdFor(cur.study.studyInstanceUid, cur.series.seriesInstanceUid, range);
        if (newId !== tileId && p.tiles.some((tl) => tl.id === newId)) return p;
        const soloTileId = p.soloTileId === tileId ? newId : p.soloTileId;
        return {
          ...p,
          soloTileId,
          tiles: p.tiles.map((tl) => {
            if (tl.id !== tileId) return tl;
            const { range: _drop, ...rest } = tl;
            void _drop;
            return { ...rest, id: newId, ...(range ? { range } : {}) };
          }),
        };
      }),
    );
  }, []);

  /** 範囲ダイアログの対象。tileId があれば既存タイルの範囲変更、無ければ新規に範囲つきで開く。 */
  const [rangeDlg, setRangeDlg] = useState<
    { study: Study; series: Series; patientKey?: string; tileId?: string; initial?: ZRange } | null
  >(null);

  /** 左の検索パネルの表示/非表示（画像の領域を広げる）。選択は保存する。読み書きできなければ表示のまま。 */
  const [leftOpen, setLeftOpen] = useState<boolean>(() => {
    try { return parseLeftPanelOpen(localStorage.getItem(LEFT_PANEL_OPEN_KEY)); } catch { return true; }
  });
  const toggleLeftPanel = () => {
    const next = !leftOpen;
    setLeftOpen(next);
    try { localStorage.setItem(LEFT_PANEL_OPEN_KEY, String(next)); } catch { /* 保存できなくても今回は切り替える */ }
  };

  /** 連結ダイアログの対象（左ツリーで選んだ 2 本以上、選んだ順）。 */
  const [concatDlg, setConcatDlg] = useState<ConcatPick[] | null>(null);
  // 3D で時相として開く入口（タイル選択・左一覧のチェック）の確認ダイアログ。
  const [phasesDlg, setPhasesDlg] = useState<ConcatPick[] | null>(null);

  /** タイルの Fusion オーバーレイを設定または解除する。 */
  const setTileFusion = useCallback(
    (patientKey: string, tileId: string, overlay: FusionOverlay | undefined) => {
      setPatients((prev) =>
        prev.map((p) => {
          if (p.patientKey !== patientKey) return p;
          return { ...p, tiles: p.tiles.map((t) => (t.id === tileId ? { ...t, fusion: overlay } : t)) };
        }),
      );
    },
    [],
  );

  // ── コンテキスト適用 ──────────────────────────────────────

  /**
   * localStorage から ViewerContext を読み取って適用する。
   * patients に依存するため useCallback で再生成しつつ、ref 経由で常に最新版を呼ぶ。
   */
  /** 自動適用の本体は後ろ（ハンギングプロトコルの節）にある。描画のたびに最新のものを入れる。 */
  const autoApplyRef = useRef<(study: Study, ts: number) => Promise<void>>(async () => {});

  const applyCtx = useCallback(async () => {
    const raw = localStorage.getItem("graphy-viewer-ctx");
    if (!raw) return;
    let ctx: ViewerContext;
    try {
      ctx = JSON.parse(raw) as ViewerContext;
    } catch {
      return;
    }
    if (ctx.ts <= processedCtxTs.current) return; // 処理済み
    processedCtxTs.current = ctx.ts;
    setHangingNotice(""); // 前に開いた検査の知らせは残さない

    const { study, series } = ctx;
    const pKey = derivePatientKey(study);

    // 左ツリーを対象患者のスタディ一覧で更新。
    setInitialPatientId(study.patientId || null);
    setInitialPatientName(study.patientName || null);
    setInitialStudyUid(study.studyInstanceUid);

    if (!series) {
      // スタディのみ選択: タイルは追加しない。患者タブが既にあればフォーカス。
      // 🔴 タイルが無いときは既存の `viewer2d.empty`（「左のツリーからシリーズを選び…」）が
      //    案内する。**そのツリーが空にならないこと**が肝で、それは上のコンテキストで担保する。
      if (patients.some((p) => p.patientKey === pKey)) {
        setActiveKey(pKey);
      }
      // 自動適用（設定が入のときだけ。既定は切）。
      await autoApplyRef.current(study, ctx.ts);
      return;
    }

    // シリーズが選択されている場合。
    const existingPatient = patients.find((p) => p.patientKey === pKey);
    // 患者タブ: 同じ患者のタブは置き換える。全患者モード: 比べるために並べているので、置き換えずに追加する
    // （同じ患者・同じ ID の別の人でも、既に開いているタイルを消さない）。
    if (existingPatient && viewMode === "tabs") {
      await replacePatientTiles(pKey, study, series);
    } else {
      await addTile(study, series);
    }
    setActiveKey(pKey);
  }, [patients, addTile, replacePatientTiles, viewMode]);

  const applyCtxRef = useRef(applyCtx);
  useEffect(() => {
    applyCtxRef.current = applyCtx;
  }, [applyCtx]);

  useEffect(() => {
    void applyCtxRef.current();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const handler = (e: StorageEvent) => {
      if (e.key === "graphy-viewer-ctx") void applyCtxRef.current();
    };
    window.addEventListener("storage", handler);
    return () => window.removeEventListener("storage", handler);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // MPR の窓で確定したマスクを、開いているシリーズへ読み戻す
  useExternalMasks(patients.flatMap((p) => p.tiles.map((tl) => ({ id: tl.id, seriesUid: tl.series.seriesInstanceUid }))));

  // ── レンダリング ──────────────────────────────────────────

  const activePatient = patients.find((p) => p.patientKey === activeKey) ?? null;

  // 患者ごとの色（出現順。表示中の患者の色は変えない）。
  const colorMapRef = useRef<PatientColorMap>(new Map());
  const colorMap = useMemo(() => {
    const m = assignPatientColors(colorMapRef.current, patients.map((p) => p.patientKey));
    colorMapRef.current = m;
    return m;
  }, [patients]);

  // 全患者モードの表示順・グリッド・単独表示。**患者のデータ（patients）は書き換えず**、見せ方だけをここに持つ。
  const allTiles = useMemo(() => patients.flatMap((p) => p.tiles), [patients]);
  // 開いているタイルの検査は自動削除から守る（backend に使用中と知らせる）
  useStudyInUse(studyUidsOfTiles(allTiles));
  const [orderPref, setOrderPref] = useState<string[]>([]);
  const orderedIds = useMemo(() => reconcileOrder(orderPref, allTiles.map((tl) => tl.id)), [orderPref, allTiles]);
  const orderedIdsRef = useRef(orderedIds);
  orderedIdsRef.current = orderedIds;
  useEffect(() => {
    setOrderPref((prev) => (prev.length === orderedIds.length && prev.every((x, i) => x === orderedIds[i]) ? prev : orderedIds));
  }, [orderedIds]);
  const [globalGrid, setGlobalGrid] = useState<{ rows: number; cols: number; solo: string | null }>({ rows: 0, cols: 0, solo: null });
  const globalPatient = useMemo<PatientSession>(() => {
    const byId = new Map(allTiles.map((tl) => [tl.id, tl] as const));
    return {
      patientKey: GLOBAL_KEY,
      patientId: "",
      patientName: "",
      tiles: orderedIds.flatMap((id) => {
        const tl = byId.get(id);
        return tl ? [tl] : [];
      }),
      gridRows: globalGrid.rows,
      gridCols: globalGrid.cols,
      soloTileId: globalGrid.solo,
    };
  }, [allTiles, orderedIds, globalGrid]);

  // 全患者モードでは TileGrid の操作を、タイルの持ち主の患者へ振り分ける。
  const patientsRef = useRef(patients);
  patientsRef.current = patients;

  // ── ハンギングプロトコル ─────────────────────────────────

  const [hangingDlg, setHangingDlg] = useState<{ study: Study; patientKey: string } | null>(null);
  /** 適用の直前の配置。持つのは 1 世代だけ（次の適用で上書きし、戻したら捨てる）。 */
  const [hangingSnapshot, setHangingSnapshot] = useState<HangingSnapshot<Tile> | null>(null);
  const globalViewRef = useRef({ order: orderPref, grid: globalGrid });
  globalViewRef.current = { order: orderedIds, grid: globalGrid };

  const openHanging = (study: Study) => {
    setHangingDlg({ study, patientKey: derivePatientKey(study) });
  };

  const buildHangingTiles = (study: Study, list: Series[]): Promise<Tile[]> => Promise.all(list.map(async (series) => {
    let instances: Instance[] = [];
    try {
      instances = await fetchInstances(study.studyInstanceUid, series.seriesInstanceUid);
    } catch { /* addTile と同じく、取得できなくても空で並べる */ }
    return { id: tileIdFor(study.studyInstanceUid, series.seriesInstanceUid), study, series, instances, syncEnabled: false };
  }));

  const [hangingManageOpen, setHangingManageOpen] = useState(false);
  const [hangingSaveDlg, setHangingSaveDlg] = useState<{ study: Study; tiles: DraftTile<Series>[]; grid: { rows: number; cols: number } } | null>(null);
  /** 自動適用の知らせ。トーストはタイル領域の中で受けるので、タイルが無いときや出た直後は届かない。画面側で出す。 */
  const [hangingNotice, setHangingNotice] = useState("");
  const viewModeRef = useRef(viewMode);
  viewModeRef.current = viewMode;

  /** 検査だけを開いたときの自動適用。何も失わないときだけ行う（{@link autoApplyDecision}）。 */
  const autoApplyHanging = async (study: Study, ts: number) => {
    setHangingNotice("");
    const patientKey = derivePatientKey(study);
    // 待っている間に別の検査が開かれたら、何もしない。
    const stale = () => processedCtxTs.current !== ts;
    const decide = () => autoApplyDecision(
      patientsRef.current.map((p) => p.patientKey), patientKey, viewModeRef.current === "global",
    );
    try {
      const settings = await fetchSettings();
      if (!isAutoApplyOn(settings)) return;
      const protocols = extractProtocols(settings).items;
      if (protocols.length === 0) return;
      const list = await fetchSeries(study.studyInstanceUid);
      const choice = chooseAutoProtocol(protocols, study, list, { portrait: window.innerHeight > window.innerWidth });
      if (!choice || stale()) return;
      const skip = (d: "has-tiles" | "other-patients") => setHangingNotice(
        t(d === "has-tiles" ? "viewer2d.hanging.auto.hasTiles" : "viewer2d.hanging.auto.otherPatients", { name: choice.protocol.name }),
      );
      const first = decide();
      if (first !== "apply") { skip(first); return; }
      const tiles = await buildHangingTiles(study, choice.plan.series);
      if (stale()) return;
      const again = decide();
      if (again !== "apply") { skip(again); return; }
      const { rows, cols } = choice.plan;
      setPatients((prev) => (prev.some((p) => p.patientKey === patientKey) ? prev : [
        ...prev,
        { patientKey, patientId: study.patientId, patientName: study.patientName ?? "", tiles, gridRows: rows, gridCols: cols },
      ]));
      setOrderPref(tiles.map((tl) => tl.id));
      if (viewModeRef.current === "global") setGlobalGrid({ rows, cols, solo: null });
      setActiveKey(patientKey);
      setHangingNotice(t("viewer2d.hanging.auto.applied", { name: choice.protocol.name }));
    } catch (e) {
      setHangingNotice(t("viewer2d.hanging.auto.failed", { detail: e instanceof Error ? e.message : String(e) }));
    }
  };
  autoApplyRef.current = autoApplyHanging;

  const applyHanging = async (patientKey: string, study: Study, choice: HangingApplyChoice) => {
    const next = await buildHangingTiles(study, choice.series);
    // 取得を待つ間にタイルや患者が変わりうるので、写しと置き換えは待った後の状態に対して行う。
    const patient = patientsRef.current.find((p) => p.patientKey === patientKey);
    if (!patient) { emitToast(t("viewer2d.hanging.patientClosed")); return; }
    const view = globalViewRef.current;
    setHangingSnapshot(takeSnapshot(patient, view));
    const nextIds = next.map((tl) => tl.id);
    setPatients((prev) => prev.map((p) =>
      p.patientKey === patientKey
        ? { ...p, tiles: next, gridRows: choice.rows, gridCols: choice.cols, soloTileId: null }
        : p));
    setOrderPref(orderAfterApply(view.order, patient.tiles.map((tl) => tl.id), nextIds));
    if (isGlobal) setGlobalGrid({ rows: choice.rows, cols: choice.cols, solo: null });
  };

  const undoHanging = () => {
    const snap = hangingSnapshot;
    if (!snap) return;
    setHangingSnapshot(null);
    if (!patientsRef.current.some((p) => p.patientKey === snap.patientKey)) {
      emitToast(t("viewer2d.hanging.patientClosed"));
      return;
    }
    setPatients((prev) => prev.map((p) => (p.patientKey === snap.patientKey ? restoreSnapshot(p, snap) : p)));
    setOrderPref(snap.global.order);
    setGlobalGrid(snap.global.grid);
  };

  const hangingControls: HangingControls = {
    blocked: !canApplyHanging(isGlobal, patients.length),
    open: openHanging,
    undo: undoHanging,
    manage: () => setHangingManageOpen(true),
    saveCurrent: (study, tiles, grid) => setHangingSaveDlg({
      study,
      grid,
      tiles: tiles.map((tl) => ({ studyUid: tl.study.studyInstanceUid, series: tl.series, virtual: isVirtualTile(tl) })),
    }),
    canUndo: !!hangingSnapshot && (isGlobal || hangingSnapshot.patientKey === activeKey),
  };
  const ownerOf = (tileId: string) => patientsRef.current.find((p) => p.tiles.some((tl) => tl.id === tileId))?.patientKey;
  const globalOps = {
    onRemoveTile: (_pk: string, tileId: string) => { const o = ownerOf(tileId); if (o) removeTile(o, tileId); },
    onSetGrid: (_pk: string, rows: number, cols: number) =>
      setGlobalGrid({ rows: Math.max(0, Math.floor(rows)), cols: Math.max(0, Math.floor(cols)), solo: null }),
    onToggleSolo: (_pk: string, tileId: string) =>
      setGlobalGrid((g) => ({
        ...g,
        solo: toggleSolo(reconcileSolo(g.solo, orderedIdsRef.current), tileId, orderedIdsRef.current.length),
      })),
    onInsertAdjacent: async (_pk: string, targetId: string, before: boolean, study: Study, series: Series) => {
      await addTile(study, series);
      const newId = tileIdFor(study.studyInstanceUid, series.seriesInstanceUid);
      setOrderPref((prev) => placeNear(reconcileOrder(prev, orderedIdsRef.current), newId, targetId, before));
      setGlobalGrid((g) => ({ ...g, solo: null }));
    },
    onSwap: (_pk: string, fromId: string, toId: string) =>
      setOrderPref((prev) => swapOrder(reconcileOrder(prev, orderedIdsRef.current), fromId, toId)),
    onSetSync: (_pk: string, tileId: string, enabled: boolean) => { const o = ownerOf(tileId); if (o) setTileSync(o, tileId, enabled); },
    onSetFusion: (_pk: string, tileId: string, overlay: FusionOverlay | undefined) => {
      const o = ownerOf(tileId);
      if (o) setTileFusion(o, tileId, overlay);
    },
    onTileRangeEdit: (_pk: string, tile: Tile) =>
      setRangeDlg({ study: tile.study, series: tile.series, patientKey: ownerOf(tile.id), tileId: tile.id, initial: tile.range }),
    onTileRangeClear: (_pk: string, tileId: string) => {
      const o = ownerOf(tileId);
      const cur = allTiles.find((tl) => tl.id === tileId);
      if (!o || !cur) return;
      setTileRange(o, tileId, undefined);
      const newId = tileIdFor(cur.study.studyInstanceUid, cur.series.seriesInstanceUid);
      setOrderPref((prev) => renameInOrder(reconcileOrder(prev, orderedIdsRef.current), tileId, newId));
    },
  };
  const tabOps = {
    onRemoveTile: removeTile,
    onSetGrid: setPatientGrid,
    onToggleSolo: toggleTileSolo,
    onInsertAdjacent: insertAdjacentTile,
    onSwap: swapTiles,
    onSetSync: setTileSync,
    onSetFusion: setTileFusion,
    onTileRangeEdit: (patientKey: string, tile: Tile) =>
      setRangeDlg({ study: tile.study, series: tile.series, patientKey, tileId: tile.id, initial: tile.range }),
    onTileRangeClear: (patientKey: string, tileId: string) => setTileRange(patientKey, tileId, undefined),
  };
  const gridPatient = isGlobal ? (patients.length > 0 ? globalPatient : null) : activePatient;

  // ── 前回検査を並べる ─────────────────────────────────────
  const insertAfterRef = useRef(tabOps.onInsertAdjacent as (typeof globalOps)["onInsertAdjacent"] | typeof insertAdjacentTile);
  insertAfterRef.current = isGlobal ? globalOps.onInsertAdjacent : insertAdjacentTile;
  const insertPriorAfter = useCallback(
    (patientKey: string, targetId: string, study: Study, series: Series) =>
      insertAfterRef.current(patientKey, targetId, false, study, series),
    [],
  );
  const priorPatients = useMemo(
    () => patients.map((p) => ({
      patientKey: p.patientKey,
      tiles: p.tiles.map((tl) => ({
        id: tl.id, study: tl.study, series: tl.series, instances: tl.instances, syncEnabled: tl.syncEnabled,
        virtual: isVirtualTile(tl) || !!tl.range,
      })),
    })),
    [patients],
  );
  const prior = usePriorCompare({
    mode,
    patientKey: activeKey,
    patients: priorPatients,
    insertAfter: insertPriorAfter,
    setSync: setTileSync,
    notify: emitToast,
  });

  return (
    <div
      style={shell}
      onDragOver={(e) => {
        // ウィンドウ内 DnD（並び替え/Fusion）のみ移動カーソルにする。
        if (!_dragPayload) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
      }}
      onDrop={(e) => {
        if (!_dragPayload) return;
        e.preventDefault();
      }}
    >
      <div style={header}>
        <strong style={{ fontSize: 14 }}>{t("viewer2d.title")}</strong>
        <button
          type="button" data-testid="left-panel-toggle" style={hbtn} aria-pressed={leftOpen}
          title={t(leftOpen ? "viewer2d.leftPanel.hide" : "viewer2d.leftPanel.show")}
          onClick={toggleLeftPanel}
        >{leftOpen ? "◀" : "▶"} {t("viewer2d.leftPanel.label")}</button>
        <div role="group" aria-label={t("viewer2d.viewMode.label")} style={segGroup} title={t("viewer2d.viewMode.hint")}>
          <button
            type="button" data-testid="viewer2d-mode-global" aria-pressed={isGlobal}
            style={{ ...segBtn, ...(isGlobal ? segBtnOn : null) }} onClick={() => changeViewMode("global")}
          >{t("viewer2d.viewMode.global")}</button>
          <button
            type="button" data-testid="viewer2d-mode-tabs" aria-pressed={!isGlobal}
            style={{ ...segBtn, ...(!isGlobal ? segBtnOn : null) }} onClick={() => changeViewMode("tabs")}
          >{t("viewer2d.viewMode.tabs")}</button>
        </div>
        <span style={{ flex: 1 }} />
        <button onClick={() => window.close()} style={hbtn}>
          {t("common.close")}
        </button>
      </div>

      <div style={body}>
        <StudyBrowser
          patients={patients}
          onAdd={addTile}
          onOpenRange={(study, series) => setRangeDlg({ study, series })}
          onOpenConcat={setConcatDlg}
          onOpenPhases={setPhasesDlg}
          hidden={!leftOpen}
          activeKey={activeKey}
          global={isGlobal}
          colors={colorMap}
          onRemoveTile={removeTile}
          viewerMode={mode}
          initialPatientId={initialPatientId}
          initialPatientName={initialPatientName}
          initialStudyUid={initialStudyUid}
        />

        <div style={rightArea}>
          {hangingNotice && (
            <div style={hangingNoticeBar} data-testid="hanging-notice" role="status">
              <span>{hangingNotice}</span>
              <button type="button" style={hbtn} onClick={() => setHangingNotice("")} aria-label={t("common.close")}>×</button>
            </div>
          )}
          {patients.length === 0 ? (
            <div style={emptyMsg}>{t("viewer2d.empty")}</div>
          ) : (
            <>
              {!isGlobal && (
                <PatientTabBar
                  patients={patients}
                  activeKey={activeKey}
                  colors={colorMap}
                  onSelect={setActiveKey}
                  onRemove={removePatient}
                />
              )}
              {/* 同じ位置の同じ部品のまま props だけ切り替える（モードを替えてもタイルの表示状態を作り直さない）。 */}
              {gridPatient && (
                <TileGrid
                  onOpenPhases={setPhasesDlg}
                  priorBar={prior.bar}
                  priorRoles={prior.roles}
                  patient={gridPatient}
                  global={isGlobal}
                  colors={colorMap}
                  onRemovePatient={removePatient}
                  onAddTransientTile={addTransientTile}
                  hanging={hangingControls}
                  mode={mode}
                  isDemo={isDemo}
                  {...(isGlobal ? globalOps : tabOps)}
                />
              )}
            </>
          )}
        </div>
        {/* タブを替えても状態が続くよう、全患者のタイルを見る場所に置く */}
        <AiSegPanel tiles={patients.flatMap((p) => p.tiles.map((tl) => ({ id: tl.id, seriesUid: tl.series.seriesInstanceUid })))} />
        <SegRevisePanel tiles={patients.flatMap((p) => p.tiles.map((tl) => ({ id: tl.id, seriesUid: tl.series.seriesInstanceUid })))} />
        <ProbabilityPanel tiles={patients.flatMap((p) => p.tiles.map((tl) => ({ id: tl.id, seriesUid: tl.series.seriesInstanceUid })))} />
        {mode === "standalone" && (
          <FindingsPanel
            studies={(gridPatient?.tiles ?? []).map((tl) => tl.study)}
            tiles={(gridPatient?.tiles ?? []).map((tl) => ({ id: tl.id, seriesUid: tl.series.seriesInstanceUid }))}
            onOpenSeries={(study, series) => addTile(study, series)}
          />
        )}
      </div>
      <CopyImageAskHost />
      {hangingManageOpen && (
        <HangingProtocolManageDialog
          load={fetchSettings}
          save={saveSettings}
          download={downloadText}
          onClose={() => setHangingManageOpen(false)}
        />
      )}
      {hangingSaveDlg && (
        <HangingProtocolSaveDialog
          study={hangingSaveDlg.study}
          tiles={hangingSaveDlg.tiles}
          grid={hangingSaveDlg.grid}
          loadSeries={fetchSeries}
          load={fetchSettings}
          save={saveSettings}
          onSaved={(name) => {
            setHangingSaveDlg(null);
            setHangingNotice(t("viewer2d.hanging.manage.saved", { name }));
          }}
          onClose={() => setHangingSaveDlg(null)}
        />
      )}
      {hangingDlg && (
        <HangingProtocolApplyDialog
          study={hangingDlg.study}
          loadSeries={fetchSeries}
          loadSettings={fetchSettings}
          closingCount={patients.find((p) => p.patientKey === hangingDlg.patientKey)?.tiles.length ?? 0}
          transientCount={patients.find((p) => p.patientKey === hangingDlg.patientKey)?.tiles.filter((tl) => tl.transient).length ?? 0}
          portrait={window.innerHeight > window.innerWidth}
          onClose={() => setHangingDlg(null)}
          onApply={(choice) => {
            const d = hangingDlg;
            setHangingDlg(null);
            void applyHanging(d.patientKey, d.study, choice);
          }}
        />
      )}
      {phasesDlg && (
        <OpenConcatDialog
          mode={mode}
          picks={phasesDlg}
          phaseMode
          onClose={() => setPhasesDlg(null)}
          onOpen={(opened) => {
            setPhasesDlg(null);
            launchViewer3dPhases(opened);
          }}
        />
      )}
      {concatDlg && (
        <OpenConcatDialog
          mode={mode}
          picks={concatDlg}
          onClose={() => setConcatDlg(null)}
          onOpen={(opened) => {
            setConcatDlg(null);
            void addConcatTile(opened);
          }}
        />
      )}
      {rangeDlg && (
        <OpenRangeDialog
          mode={mode}
          studyUid={rangeDlg.study.studyInstanceUid}
          seriesUid={rangeDlg.series.seriesInstanceUid}
          title={`#${rangeDlg.series.seriesNumber ?? "?"} ${rangeDlg.series.modality ?? ""} ${rangeDlg.series.seriesDescription ?? ""}`.trim()}
          initial={rangeDlg.initial}
          onClose={() => setRangeDlg(null)}
          onOpen={(range) => {
            const d = rangeDlg;
            setRangeDlg(null);
            if (d.patientKey && d.tileId) {
              setTileRange(d.patientKey, d.tileId, range);
              const newId = tileIdFor(d.study.studyInstanceUid, d.series.seriesInstanceUid, range);
              const oldId = d.tileId;
              setOrderPref((prev) => renameInOrder(reconcileOrder(prev, orderedIdsRef.current), oldId, newId));
            } else void addTile(d.study, d.series, range);
          }}
        />
      )}
    </div>
  );
}

// ── PatientTabBar ─────────────────────────────────────────────

function PatientTabBar({
  patients,
  activeKey,
  colors,
  onSelect,
  onRemove,
}: {
  patients: PatientSession[];
  activeKey: string;
  colors: PatientColorMap;
  onSelect: (key: string) => void;
  onRemove: (key: string) => void;
}) {
  const { t } = useI18n();
  return (
    <div style={tabBar}>
      {patients.map((p) => {
        const label = p.patientName || p.patientId || "—";
        const isActive = p.patientKey === activeKey;
        return (
          <div key={p.patientKey} style={{ ...tabItem, ...(isActive ? tabItemActive : {}) }}>
            <button onClick={() => onSelect(p.patientKey)} style={tabLabel}>
              <span aria-hidden="true" style={{ ...colorDot, background: patientColorOf(colors, p.patientKey).solid }} />
              {label}
              <span style={{ fontSize: 11, color: "#8a98a6", marginLeft: 4 }}>({p.tiles.length})</span>
            </button>
            <button
              onClick={() => onRemove(p.patientKey)}
              style={tabClose}
              title={t("viewer2d.removePatient")}
            >
              ×
            </button>
          </div>
        );
      })}
    </div>
  );
}

// ── 全患者モードの患者標識 ─────────────────────────────────────

interface PatientTag {
  name: string;
  id: string;
  initial: string;
  color: PatientColor;
}

interface LegendEntry extends PatientTag {
  key: string;
  count: number;
}

/** 全患者モードの凡例。誰のタイルが開いているか・今の操作がどの患者に効くかを常に見せる（取り違え防止）。 */
function PatientLegend({
  entries,
  targetKey,
  onFlash,
  onRemove,
}: {
  entries: LegendEntry[];
  /** 操作の対象の患者（最後に触ったタイルの患者）。 */
  targetKey: string | null;
  onFlash: (key: string) => void;
  onRemove: (key: string) => void;
}) {
  const { t } = useI18n();
  return (
    <div style={legendBar} data-testid="patient-legend">
      <span style={legendLabel}>{t("viewer2d.legend.label")}</span>
      {entries.map((e) => {
        const isTarget = e.key === targetKey;
        return (
          <div
            key={e.key}
            data-testid="patient-legend-chip"
            data-target={isTarget || undefined}
            style={{ ...legendChip, borderColor: e.color.solid, background: e.color.tint, ...(isTarget ? { boxShadow: `0 0 0 2px ${e.color.solid}` } : null) }}
          >
            <button
              type="button"
              onClick={() => onFlash(e.key)}
              style={legendChipMain}
              title={t("viewer2d.legend.flash")}
            >
              <span aria-hidden="true" style={{ ...patientBadge, background: e.color.solid, color: e.color.onSolid }}>{e.initial}</span>
              <strong style={patientNameText}>{e.name || e.id || "—"}</strong>
              {e.name && e.id && e.id !== e.name ? <span style={patientIdText}>{e.id}</span> : null}
              <span style={legendCount}>{e.count}</span>
              {isTarget && <span style={legendTarget}>{t("viewer2d.legend.target")}</span>}
            </button>
            <button type="button" onClick={() => onRemove(e.key)} style={legendClose} title={t("viewer2d.removePatient")}>×</button>
          </div>
        );
      })}
    </div>
  );
}

// ── TileGrid ──────────────────────────────────────────────────

function TileGrid({
  patient,
  global,
  colors,
  onRemovePatient,
  mode,
  isDemo,
  onRemoveTile,
  onSetGrid,
  onToggleSolo,
  onInsertAdjacent,
  onSwap,
  onSetSync,
  onSetFusion,
  onTileRangeEdit,
  onTileRangeClear,
  onAddTransientTile,
  hanging,
  onOpenPhases,
  priorBar,
  priorRoles,
}: {
  /** 前回検査の帯。引数は 3D ポイントのツールへ切り替える操作。 */
  priorBar: (selectPointTool: () => void) => ReactNode;
  priorRoles: ReadonlyMap<string, "current" | "prior">;
  /** 選んだシリーズを 3D で時相として開く（確認ダイアログを出す）。 */
  onOpenPhases: (picks: ConcatPick[]) => void;
  /** 患者タブでは表示中の患者。全患者モードでは全タイルを並べた仮の患者（GLOBAL_KEY）。 */
  patient: PatientSession;
  /** 全患者モード（タイルに患者の色枠・ラベルを付け、操作の対象を最後に触ったタイルの患者に絞る）。 */
  global: boolean;
  colors: PatientColorMap;
  onRemovePatient: (patientKey: string) => void;
  mode: "standalone" | "web";
  /** 公開デモ（backendが該当APIを403にする）。Viewer2DMenuBar/RoiManagerPanelへ伝播する。 */
  isDemo: boolean;
  onRemoveTile: (patientKey: string, tileId: string) => void;
  onSetGrid: (patientKey: string, rows: number, cols: number) => void;
  onToggleSolo: (patientKey: string, tileId: string) => void;
  onInsertAdjacent: (patientKey: string, targetId: string, before: boolean, study: Study, series: Series) => void;
  onSwap: (patientKey: string, fromId: string, toId: string) => void;
  onSetSync: (patientKey: string, tileId: string, enabled: boolean) => void;
  onSetFusion: (patientKey: string, tileId: string, overlay: FusionOverlay | undefined) => void;
  onTileRangeEdit: (patientKey: string, tile: Tile) => void;
  onTileRangeClear: (patientKey: string, tileId: string) => void;
  /** プラグインが開いた一時タイルを患者のタイル列へ足す。 */
  onAddTransientTile: (tile: TransientTileInit) => void;
  hanging: HangingControls;
}) {
  const { t } = useI18n();
  const n = patient.tiles.length;
  // 単独表示中のタイル（消された・1 枚だけのときは通常表示）。
  const soloTileId = n > 1 ? reconcileSolo(patient.soloTileId, patient.tiles.map((tl) => tl.id)) : null;
  // actions（useMemo）から**最新の**タイル一覧を引くための参照。actions を tiles に依存させると
  // タイルを開くたびに host が作り直され、プラグイン側の購読が切れる。
  const tilesRef = useRef<Tile[]>(patient.tiles);
  tilesRef.current = patient.tiles;

  // ROI（幾何注釈）の自動保存（`fw/roi-manager-design.md` M5）。
  // 収集は患者単位（annotation state は本体でグローバル）。復元は各タイル（Viewer2D）が行う。
  // **収集に `getLoadedRois()` を渡すのが要点**: 表示していないシリーズの ROI を持ち越さないと、
  // 差分検出が「消えた」と判定して墓標を立て、実際に消えてしまう。
  // 全患者モードでは見えている**患者ごと**に収集を登録する（タイルの持ち主は study から引く）。
  const visiblePatientKeys = useMemo(
    () => [...new Set(patient.tiles.map((tl) => derivePatientKey(tl.study)))].filter(Boolean).sort().join("\u0000"),
    [patient.tiles],
  );
  useEffect(() => {
    const pks = visiblePatientKeys ? visiblePatientKeys.split("\u0000") : [];
    if (pks.length === 0) return;
    const unregisters = pks.map((pk) =>
      registerRoiCollector(pk, () => collectRoisForPatient(pk, getLoadedRois(pk))),
    );
    const ev = csToolsEnums.Events;
    // ロックと表示の切り替えも保存項目（isLocked・isVisible）なので聞く。
    const names = [
      ev.ANNOTATION_ADDED,
      ev.ANNOTATION_MODIFIED,
      ev.ANNOTATION_REMOVED,
      ev.ANNOTATION_LOCK_CHANGE,
      ev.ANNOTATION_VISIBILITY_CHANGE,
    ].filter(Boolean) as string[];
    const onChange = () => pks.forEach((pk) => scheduleRoiSave(pk));
    for (const name of names) eventTarget.addEventListener(name, onChange);
    // ラベル・scope・プラグイン属性の変更も保存対象なのでメタ store も見る。
    // 塗り ROI のメタ（名前・グループなど）は形の ROI 文書に載らないので、変わっても保存を予約しない。
    const unsubMeta = subscribeRoiMaskChanged((id) => {
      if (!isMaskId(id)) onChange();
    });
    // 3D の solid（球など）と 3D の定規は、変わったシリーズだけ保存する（患者ごと）。
    const stopSolids = pks.map((pk) => startSolidAutosave(pk));
    const stopMeasures = pks.map((pk) => startMeasureAutosave(pk));
    // 塗り ROI（マスク）は別テーブルへ、変更があったものだけを保存する。
    const stopMasks = startMaskPersistence();
    // 閉じる・再読み込みの直前に、保存待ちを送る。
    const stopUnload = startUnloadFlush();
    return () => {
      stopUnload();
      stopMasks();
      for (const name of names) eventTarget.removeEventListener(name, onChange);
      unsubMeta();
      stopSolids.forEach((stop) => stop());
      stopMeasures.forEach((stop) => stop());
      // 解除時に保留中の保存を流し切る（ウィンドウを閉じて計測が消えるのを防ぐ）。
      unregisters.forEach((u) => u());
    };
  }, [visiblePatientKeys]);

  // Row×Col レイアウト: どちらか未指定(0)なら他方 or タイル数から自動導出。
  const rows = patient.gridRows > 0 ? patient.gridRows : 0;
  const cols =
    patient.gridCols > 0
      ? patient.gridCols
      : rows > 0
        ? Math.max(1, Math.ceil(n / rows)) // 行だけ指定なら列はタイル数から算出
        : autoTileCols(n);

  // 各タイルが現在表示中の C/T インデックス（tileId → {c,t}）。
  // Fusion で「ドロップ元タイルで表示中の C/T スタック」を引き継ぐために参照する。
  const tileDimsRef = useRef<Map<string, { c: number; t: number; z: number }>>(new Map());
  // Histogram 解析ダイアログの対象（開いている時のみ non-null）。
  const [histo, setHisto] = useState<{ tile: Tile; z: number; c: number; t: number } | null>(null);
  const [valueInsp, setValueInsp] = useState<{ tile: Tile } | null>(null);
  const [resample, setResample] = useState<{ tile: Tile; c: number; t: number; roiCenter: [number, number, number] | null } | null>(null);
  const [stitchOpen, setStitchOpen] = useState(false);
  const [fourier, setFourier] = useState<{ tileId: string; label: string } | null>(null);
  const [suvTarget, setSuvTarget] = useState<{ imageId: string; seriesUid: string; save?: SuvSaveContext } | null>(null);
  const [tagTarget, setTagTarget] = useState<{ tile: Tile; sop: string | null } | null>(null);
  const [reportTarget, setReportTarget] = useState<Tile | null>(null);
  // SC 保存ダイアログ（開いた時点で撮った画像と参照を持つ）。
  const [saveSc, setSaveSc] = useState<{ tile: Tile; ref: KeyImageRef | null; snapshot: TileSnapshot; request?: SaveScRequest & { onResult: (r: SaveScReply) => void } } | null>(null);
  // 画像の書き出し窓（開いた時点で撮った画像を持つ）。
  const [imageExport, setImageExport] = useState<{ tileId: string; snapshot: TileSnapshot; meta: ImageExportMeta; blocks: { pixels: ExportBlock | null; values: ExportBlock | null; dicom: DicomBlock | null; dicomTags: DicomTagsBlock | null }; cropRect: PixelRect | null; modality: string | null; initial: Partial<ExportSelection> | null; request?: ExportImageDialogRequest; series: (SeriesCaps & { ids: string[]; instanceBySop: Map<string, number | null> }) | null; dicomRef: { studyUid: string; seriesUid: string; sopUid: string } | null } | null>(null);
  const [maxSectionTarget, setMaxSectionTarget] = useState<Tile | null>(null);
  const [textureTarget, setTextureTarget] = useState<Tile | null>(null);
  const [filterImageTarget, setFilterImageTarget] = useState<Tile | null>(null);
  const [filterLayerTarget, setFilterLayerTarget] = useState<Tile | null>(null);
  // コントラスト調整（W/L）ダイアログの対象（開いている時のみ non-null）。
  const [wlAdjust, setWlAdjust] = useState<WlTarget | null>(null);

  // リファレンスライン表示の ON/OFF（このタブ内の全タイルに適用）。
  const [refLines, setRefLines] = useState(false);

  // 画像下のツールパネル（操作バー＋スライダー群＋Fusion バー）の表示 ON/OFF（このタブ内の全タイルに適用）。
  // OFF にすると全タイルが同一サイズの画像パネルになり、次元数の違うシリーズも同じ大きさで比較できる。
  // View メニューと右クリックメニューはこの単一の状態を共有するため、常に表示が一致する。
  // 初期値は環境設定 viewer.toolPanelDefault（既定: 閉＝画像のみ）。設定の取得が済んだ時点で一度だけ反映する。
  const [panelVisible, setPanelVisible] = useState(false);
  // 値スケールバー（W/L 窓のカラーバー）の ON/OFF。全タイル一括で、表示の見せ方と同じく保存する（既定 OFF）。
  const [scaleBarOn, setScaleBarOn] = useState<boolean>(() => {
    try { return parseScaleBarSetting(localStorage.getItem(SCALE_BAR_KEY)); } catch { return false; }
  });
  const toolPanelDefault = useToolPanelDefault();
  useEffect(() => {
    if (toolPanelDefault !== null) setPanelVisible(toolPanelDefault);
  }, [toolPanelDefault]);

  // タイル枠の右クリックメニュー（画面座標）。null=非表示。
  const [frameMenu, setFrameMenu] = useState<{ x: number; y: number; tileId: string } | null>(null);
  // 右ボタンを押した位置。動かさずに離したクリックだけをメニューにする（右ドラッグは cornerstone の Zoom）。
  const rightDownRef = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => {
    const down = (e: MouseEvent) => { if (e.button === 2) rightDownRef.current = { x: e.clientX, y: e.clientY }; };
    window.addEventListener("mousedown", down, true);
    return () => window.removeEventListener("mousedown", down, true);
  }, []);
  /** ROI の上での右クリックメニュー（スプライン Fit）。null=非表示。 */
  const [roiMenu, setRoiMenu] = useState<{
    x: number; y: number; uid: string; fitted: boolean; splineable: boolean; measure: boolean; convertible: boolean;
    /** 点の追加・削除ができる（ポリゴン / ポリゴンライン）。 */
    editable: boolean;
    /** 右クリック位置に制御点がある（「この点を削除」を有効にする）。 */
    atPoint: boolean;
    /** 開いたポリゴンライン（「続きを描く」の対象）。 */
    openLine: boolean;
    /** フリーライン（線のドラッグの扱いを選ぶ項目を出す）。 */
    freeLine: boolean;
    /** 選択中の開いたポリゴンラインがちょうど 2 本（「つなぐ」を有効にする）。 */
    joinable: boolean;
  } | null>(null);
  // ROI を別シリーズへ写す宛先の選択（ダイアログ）。
  const [transferDlg, setTransferDlg] = useState<{ uid: string; src: string; name: string; candidates: RoiTransferCandidate[] } | null>(null);
  // 右クリックした ROI を描いているキャンバス（点の追加・削除・続きを描くで使う）。
  const roiMenuHostRef = useRef<HTMLDivElement | null>(null);
  const openFrameMenu = useCallback((e: React.MouseEvent, tileId: string) => {
    // 画像キャンバス上は cornerstone の右ドラッグ Zoom を優先し、原則メニューを出さない。
    // **ただし ROI の上だけは例外**（その ROI への操作を出す。空きスペースでは従来どおり Zoom）。
    const panel = (e.target as HTMLElement).closest?.("[data-graphy-image-panel]") as HTMLElement | null;
    if (panel) {
      const host = panel.querySelector<HTMLDivElement>('[data-testid="viewer2d-canvas-host"]');
      const hit = host ? annotationAtClientPoint(host, e.clientX, e.clientY) : null;
      // ROI の上ならメニューを出す（複製はどの ROI でもできるので、スプライン可否では絞らない）。
      if (hit?.annotationUID) {
        e.preventDefault();
        roiMenuHostRef.current = host;
        const selected = selectedAnnotations();
        setRoiMenu({
          x: e.clientX,
          y: e.clientY,
          uid: hit.annotationUID as string,
          fitted: isSplineFitted(hit),
          splineable: canSplineFit(hit),
          measure: annotationRoiKind(hit) === "measure",
          convertible: canConvertMeasureToRoi(hit?.metadata?.toolName),
          editable: canEditPoints(hit),
          atPoint: host ? hasPointAt(hit, host, e.clientX, e.clientY) : false,
          openLine: isOpenPolyline(hit),
          freeLine: isOpenFreehandLine(hit),
          joinable: selected.length === 2 && selected.every(isOpenPolyline),
        });
        return;
      }
      // ROI の外: 動かさない右クリックなら「この画像のタグを表示」などのメニュー。ドラッグ（Zoom）では出さない。
      const down = rightDownRef.current;
      if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) <= RIGHT_CLICK_SLOP_PX) {
        e.preventDefault();
        setFrameMenu({ x: e.clientX, y: e.clientY, tileId });
      }
      return;
    }
    e.preventDefault();
    setFrameMenu({ x: e.clientX, y: e.clientY, tileId });
  }, []);
  useEffect(() => {
    if (!roiMenu) return;
    const close = () => setRoiMenu(null);
    const onKey = (ev: KeyboardEvent) => { if (ev.key === "Escape") setRoiMenu(null); };
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [roiMenu]);
  useEffect(() => {
    if (!frameMenu) return;
    const close = () => setFrameMenu(null);
    const onKey = (ev: KeyboardEvent) => { if (ev.key === "Escape") setFrameMenu(null); };
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [frameMenu]);

  // 画面を離れるときに、プラグインが開いた窓を本体側で閉じる（H30）。
  // **プラグインの後始末を当てにしない** — プラグインが例外で落ちても、
  // ビューアが消えた後に窓だけ浮いている状態を作らないため。
  useEffect(
    () => () => {
      closeAllPluginWindows();
      closeAllSeriesPanels();
    },
    [],
  );

  // タイル選択状態（Shift+左クリックでトグル）。将来の一括操作の対象指定に使う。
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const toggleSelect = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }, []);

  // シリーズ Sync は SeriesViewer がグローバル coordinator（sliceSync）＋
  // Cornerstone synchronizer（表示状態）で直接連動する。ここでは Sync ON 枚数のみ把握し、
  // 2 枚以上で枠線ハイライト（実同期の成立判定は coordinator 側）。
  // Sync は患者ごとに閉じる（sliceSync の group）ので、枠の強調も同じ患者の中で 2 枚以上のときだけ。
  const syncedByPatient = useMemo(() => {
    const m = new Map<string, number>();
    for (const tl of patient.tiles) {
      if (!tl.syncEnabled) continue;
      const k = derivePatientKey(tl.study);
      m.set(k, (m.get(k) ?? 0) + 1);
    }
    return m;
  }, [patient.tiles]);

  // 最後に操作したタイル（全患者モードの「操作の対象の患者」の表示と、ROI マネージャの対象に使う）。
  const [focusedTileId, setFocusedTileId] = useState<string | null>(null);
  const focusedTile = patient.tiles.find((tl) => tl.id === focusedTileId) ?? null;
  const focusedPatientKey = focusedTile ? derivePatientKey(focusedTile.study) : null;
  // ROI マネージャに出すシリーズ。画面に出ているタイルのシリーズ（連結タイルは構成するシリーズ全部）。
  const shownRoiSeries = useMemo(
    () =>
      patient.tiles.flatMap((tl) =>
        (tl.concat ? tl.concat.parts.map((pt, i) => ({ study: pt.study, series: pt.series, label: tl.concat?.labels[i], phase: tl.concat?.axis === "t" ? { index: i, total: tl.concat.parts.length } : undefined })) : [{ study: tl.study, series: tl.series, label: undefined, phase: undefined }]).map(
          (x) => ({
            patientKey: derivePatientKey(x.study),
            patientName: x.study.patientName || x.study.patientId || "",
            seriesUid: x.series.seriesInstanceUid,
            phase: x.phase,
            study: x.study,
            label: x.label ?? `#${x.series.seriesNumber ?? "?"} ${x.series.modality ?? ""} ${x.series.seriesDescription ?? ""}`.trim(),
          }),
        ),
      ),
    [patient.tiles],
  );
  // 凡例のチップを押したとき、その患者のタイルを短く強調する。
  const [flashKey, setFlashKey] = useState<string | null>(null);
  const flashTimer = useRef<number | null>(null);
  // 編集の規則は、2D の画面を開いている間だけ。
  useEffect(() => resetEditRules, []);
  useEffect(() => () => { if (flashTimer.current) window.clearTimeout(flashTimer.current); }, []);
  const flashPatient = (pk: string) => {
    setFlashKey(pk);
    if (flashTimer.current) window.clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(() => setFlashKey(null), 1400);
  };

  // ドロップ処理（DnD ペイロード種別によってタイル操作を振り分け）
  const handleDrop = useCallback(
    (targetTileId: string, zone: "before" | "after" | "center" | "none") => {
      const payload = _dragPayload;
      if (!payload || zone === "none") return;

      if (payload.type === "series") {
        if (zone === "center") {
          const targetTile = patient.tiles.find((tl) => tl.id === targetTileId);
          // 連結タイルは Fusion の重ね先にできない（背景の座標系が複数シリーズにまたがる）。
          if (targetTile && isVirtualTile(targetTile)) {
            emitToast(t(virtualDisabledKey(targetTile)));
            return;
          }
          // 別の患者のシリーズは重ねない（患者の取り違え防止）。
          if (targetTile && derivePatientKey(payload.study) !== derivePatientKey(targetTile.study)) {
            emitToast(t("viewer2d.fusion.crossPatient"));
            return;
          }
          if (payload.series.modality === "RTIMAGE") {
            emitToast(t("rtdose.rtimageNoOverlay"));
            return;
          }
          // センタードロップ → Fusion オーバーレイに設定（既ロード済みシリーズも可）
          void fetchInstances(payload.study.studyInstanceUid, payload.series.seriesInstanceUid)
            .then((instances) => {
              onSetFusion(patient.patientKey, targetTileId, {
                study: payload.study,
                series: payload.series,
                instances,
                opacity: 0.5,
              });
            })
            .catch(() => {
              onSetFusion(patient.patientKey, targetTileId, {
                study: payload.study,
                series: payload.series,
                instances: [],
                opacity: 0.5,
              });
            });
        } else {
          // 既にタイルに読み込まれているシリーズは重複挿入しない
          const alreadyLoaded = patient.tiles.some(
            (t) => !t.concat && t.series.seriesInstanceUid === payload.series.seriesInstanceUid,
          );
          if (!alreadyLoaded) {
            void onInsertAdjacent(
              patient.patientKey,
              targetTileId,
              zone === "before",
              payload.study,
              payload.series,
            );
          }
        }
      } else if (payload.type === "tile") {
        // 患者タブでは別の患者のタイルは来ない。全患者モードでは来るので、並べ替えは通し、Fusion だけ断る。
        if ((global || payload.patientKey === patient.patientKey) && payload.tileId !== targetTileId) {
          if (zone === "center") {
            // タイルヘッダを中央ドロップ → そのタイルのシリーズを Fusion に設定。
            // ドロップ元タイルで表示中だった C/T を引き継ぐ（1ch 目固定を避ける）。
            const srcTile = patient.tiles.find((t) => t.id === payload.tileId);
            const dstTile = patient.tiles.find((t) => t.id === targetTileId);
            if (srcTile && dstTile && derivePatientKey(srcTile.study) !== derivePatientKey(dstTile.study)) {
              emitToast(t("viewer2d.fusion.crossPatient"));
              return;
            }
            const virtualTile = [srcTile, dstTile].find((x) => x && isVirtualTile(x));
            if (virtualTile) {
              emitToast(t(virtualDisabledKey(virtualTile)));
              return;
            }
            if (srcTile?.series.modality === "RTIMAGE") {
              emitToast(t("rtdose.rtimageNoOverlay"));
              return;
            }
            if (srcTile) {
              const dims = tileDimsRef.current.get(payload.tileId);
              // ドラッグ元タイルで適用中の LUT を Fusion オーバーレイへ引き継ぐ。
              const srcLut = queryViewerCommand(payload.tileId, (c) => c.getLutData());
              onSetFusion(patient.patientKey, targetTileId, {
                study: srcTile.study,
                series: srcTile.series,
                instances: srcTile.instances,
                opacity: 0.5,
                initialC: dims?.c ?? 0,
                initialT: dims?.t ?? 0,
                initialLut: srcLut,
              });
            }
          } else {
            onSwap(patient.patientKey, payload.tileId, targetTileId);
          }
        }
      }
    },
    // patient 全体に依存させる。patient.patientKey だけだとタイル追加後も
    // 古い patient.tiles を握ったままになり、srcTile / 重複判定が壊れる。
    [patient, global, onInsertAdjacent, onSwap, onSetFusion, t],
  );

  // メニュー/ツールバーのコマンド対象: 選択タイル → 無ければ全タイル。
  /** タイルの表示中の画像を初期位置にしてタグビューアを開く。タイルが無ければ false。 */
  const openTagsOf = (tileId: string | undefined): boolean => {
    const tile = patient.tiles.find((tl) => tl.id === tileId);
    if (!tile) return false;
    // 保管庫に無い画像には DICOM の属性が無い（合成のメタデータを「タグ」として見せない）。
    if (tile.transient) { emitToast(t("series.transient.disabled")); return true; }
    // 表示中の imageId から SOP を引く。引けなければ（blank など）シリーズ先頭＝null（誤った SOP を載せない）。
    const imageId = queryViewerCommand(tile.id, (c) => c.getSuvContext())?.imageId;
    setTagTarget({ tile, sop: imageId ? sopFromImageId(imageId) : null });
    return true;
  };
  const lastAmbiguousToast = useRef(0);
  const lutRefTileRef = useRef<string | null>(null);
  /** 他シリーズのキー画像へ進んだとき、新しいタイルが開いて狙いの画像を出すまで待つ上限（実測の根拠は無い経験値）。 */
  const KEY_OPEN_TIMEOUT_MS = 5000;
  const resolveTargets = useCallback(() => {
    if (selectedIds.size > 0) return [...selectedIds];
    // 全患者モードでは、全患者に一斉に効かせない。最後に触ったタイルの患者のタイルだけ。
    const r = defaultTargets(
      patient.tiles.map((tl) => ({ id: tl.id, patientKey: derivePatientKey(tl.study) })),
      focusedTileId ?? getFocusedTile(),
      global,
    );
    if (r.ambiguous && Date.now() - lastAmbiguousToast.current > 2000) {
      lastAmbiguousToast.current = Date.now();
      emitToast(t("viewer2d.scope.ambiguous"));
    }
    return r.ids;
  }, [selectedIds, patient.tiles, focusedTileId, global, t]);
  // プラグインの既定の対象。別のプラグインが計算した一時タイルを入れない（DWI を読むつもりが計算結果を読む事故を防ぐ）。
  // tileId を明示した呼び出しは対象にかかわらず通る（計算したプラグイン自身が読むため）。
  const pluginTargets = useCallback(
    () => resolveTargets().filter((id) => !patient.tiles.some((tl) => tl.id === id && tl.transient)),
    [resolveTargets, patient.tiles],
  );
  /** この tileId が一時タイルか（最新のタイル一覧から引く。actions は tiles に依存させない）。 */
  const isTransientTileId = (id: string) => tilesRef.current.some((tl) => tl.id === id && !!tl.transient);
  /** この seriesUid が開いている一時タイルのものか（`loadVolume` 等の参照が合成 UID を指していないか）。 */
  const isTransientSeriesUid = (uid: string | undefined) => !!uid && tilesRef.current.some((tl) => tl.transient?.seriesUid === uid);
  /**
   * ROI の**貼り付け先タイルを 1 つに決める**。決まらなければ null。
   *
   * <p>🔴 既定の `resolveTargets()`（選択タイル → 無ければ全タイル）を貼り付けに使うと、
   * **開いている全タイルに複製が生える**。かといって毎回タイルを選ばせるのは煩わしいので、
   * 「選択が 1 つならそれ／タイルが 1 つならそれ／それ以外は最後に触ったタイル」とする。
   * ROI をコピーするにはその ROI をクリックする＝タイルに触る必要があるので、
   * 通常の操作の流れでは必ず決まる。
   */
  /** 「AI 分割」の指定先は、ROI を作るときと同じ決め方のタイル。 */
  const openAiSegForTarget = () => {
    const id = resolveRoiEditTarget();
    const tile = patient.tiles.find((tl) => tl.id === id) ?? patient.tiles[0];
    if (!tile) return emitToast(t("inference.seg.noTile"));
    if (isVirtualTile(tile)) return emitToast(t("inference.seg.virtual"));
    void openAiSeg(
      {
        tileId: tile.id,
        studyUid: tile.study.studyInstanceUid,
        seriesUid: tile.series.seriesInstanceUid,
        seriesLabel: `#${tile.series.seriesNumber ?? "?"} ${tile.series.modality ?? ""} ${tile.series.seriesDescription ?? ""}`.trim(),
      },
      (n) => t("inference.seg.defaultName", { n }),
    );
  };
  const resolveRoiEditTarget = useCallback((): string | null => {
    if (selectedIds.size === 1) return [...selectedIds][0];
    if (patient.tiles.length === 1) return patient.tiles[0].id;
    // ツールバーの「操作の対象」（resolveTargets）と同じ順序。見出しのクリックでも宛先が変わる。
    const focused = focusedTileId ?? getFocusedTile();
    if (focused && patient.tiles.some((tl) => tl.id === focused)) return focused;
    return null;
  }, [selectedIds, patient.tiles, focusedTileId]);
  // コピー・複製の宛先は、ROI を持つタイル（画像のクリックに頼らない）。
  const roiOwnerTile = useCallback(
    (uid: string): string | null =>
      ownerTileOf(patient.tiles.map((tl) => tl.id), (id) => queryViewerCommand(id, (c) => c.ownsRoi(uid)) === true),
    [patient.tiles],
  );
  // 塗りを輪郭にするのは、その塗りの元画像を表示しているタイル。
  const maskToContour = (maskId: string, segIndex: number, name: string) => {
    for (const tile of patient.tiles) {
      const res = queryViewerCommand(tile.id, (c) => c.maskToContours(maskId, segIndex, name));
      if (res && !(res.ok === false && res.reason === "not-here")) return res;
    }
    notify(t("roi.toContour.noTile"));
    return null;
  };
  // ROI の内外の置き換え: 選んだ ROI を持つタイルを探す。
  const maskReplaceContext = (operands: RoiOperand[]): MaskReplaceContextResult => {
    let blocked: MaskReplaceContextResult = { ok: false, reason: "not-here" };
    for (const tile of patient.tiles) {
      if (isTransientTileId(tile.id)) continue;
      const res = queryViewerCommand(tile.id, (c) => c.getMaskReplaceContext(operands));
      if (res?.ok) return res;
      if (res && res.reason !== "not-here") blocked = res;
    }
    return blocked;
  };
  // SC 保存の対象（選んだタイル）を決めて、いまの見えを撮る。画面の操作と外部 AI クライアントの依頼が共用する。
  const prepareSaveSc = (tileId?: string): { ok: true; tile: Tile; ref: KeyImageRef | null; snapshot: TileSnapshot } | { ok: false; key: string; reason: string } => {
    const tid = tileId ?? resolveRoiEditTarget();
    const tile = patient.tiles.find((tl) => tl.id === tid);
    if (!tid || !tile) return { ok: false, key: "saveSc.pickTile", reason: "no-tile" };
    if (isVirtualTile(tile)) return { ok: false, key: virtualDisabledKey(tile), reason: "sc-virtual" };
    if (tile.instances.some(isVideoInstance)) return { ok: false, key: "saveSc.video", reason: "sc-video" };
    // 参照は画像を撮るのと同じ時点の値にする。
    const ref = getSeriesCommands(tid)?.currentKeyRef() ?? null;
    const snapshot = snapshotTile(tid, tile.series.modality);
    if (!snapshot) return { ok: false, key: "saveSc.captureFailed", reason: "sc-capture" };
    return { ok: true, tile, ref, snapshot };
  };
  // 画像の書き出し窓を開く。対象・撮影は SC 保存と同じ規則。
  // 外部の依頼で開く途中（設定の読み込み中）も「開いている」と数える。
  const exportOpeningRef = useRef(false);
  const openImageExport = async (tileId?: string, request?: ExportImageDialogRequest) => {
    const r = prepareSaveSc(tileId);
    if (!r.ok) { if (request) request.onResult({ ok: false, error: r.reason }); else notify(t(r.key)); return; }
    if (request) exportOpeningRef.current = true;
    try {
    const tid = r.tile.id;
    const element = tileViewportElement(tid);
    const imageId = (getEnabledElement(element!)?.viewport as unknown as { getCurrentImageId?: () => string } | undefined)?.getCurrentImageId?.() ?? null;
    const colorImage = imageId ? cache.getImage(imageId)?.color === true : false;
    // 原寸の画素は、元の格子を持つ画像だけ（重ね合わせの合成・断面の組み直し・厚み合成は画面と別物になる）。
    const block: ExportBlock | null = !imageId ? "unreadable"
      : /^graphy-(thickslab|reformat):/.test(imageId) ? "synthetic"
      : r.snapshot.overlay ? "overlay"
      : null;
    const canvas = element?.querySelector("canvas") as HTMLCanvasElement | null;
    let crop: PixelRect | null = null;
    const bounds = roiBoundsFromCanvasPoints(selectedRoiCanvasPoints(tid));
    if (bounds && canvas?.clientWidth && canvas.clientHeight) crop = cropRect(bounds, canvas.clientWidth, canvas.clientHeight, canvas.width / canvas.clientWidth);
    const instanceNumber = r.ref ? r.tile.instances.find((i) => i.sopInstanceUid === r.ref!.sopInstanceUid)?.instanceNumber ?? null : null;
    // DICOM: 元の格子を持つ実画像で、standalone のときだけ。動画・連結・一時のタイルは、この前（prepareSaveSc）で窓自体が開かない。
    const sopUid = r.ref?.sopInstanceUid ?? (imageId ? sopOfImageId(imageId) : null);
    const dicomBlock: DicomBlock | null = !desktop() ? "web" : !imageId || !sopUid ? "unreadable" : isSyntheticImageId(imageId) ? "synthetic" : null;
    const openVs = queryViewerCommand(tid, (c) => c.getViewState());
    const dicomTags: DicomTagsBlock | null = imageId && suvForImageId(imageId) ? "suv" : colorImage ? "color" : !isUsableWindow(openVs) ? "window" : null;
    let initial: Partial<ExportSelection> | null = null;
    try { initial = parseLastSelection((await fetchSettings())[IMAGE_EXPORT_KEY]); } catch { initial = null; }
    // シリーズ全体: フォーカス中のタイルの画像の並び（範囲つきで開いたタイルはその範囲だけ）。合成の画像が混じれば選べない。
    const seriesIds = queryViewerCommand(tid, (c) => c.getStackImageIds()) ?? [];
    const series = seriesIds.length > 1
      ? {
          count: seriesIds.length,
          ids: seriesIds,
          blocked: (seriesIds.some((id) => /^graphy-(thickslab|reformat):/.test(id)) ? "synthetic" : colorImage ? "color" : null) as ExportBlock | null,
          dicomBlocked: (seriesIds.some(isSyntheticImageId) ? "synthetic" : null) as DicomBlock | null,
          instanceBySop: new Map<string, number | null>(r.tile.instances.map((i) => [i.sopInstanceUid, i.instanceNumber ?? null])),
        }
      : null;
    setImageExport({
      series,
      tileId: tid,
      snapshot: r.snapshot,
      meta: { modality: r.tile.series.modality, seriesNumber: r.tile.series.seriesNumber, instanceNumber },
      blocks: { pixels: block, values: block ?? (colorImage ? "color" : null), dicom: dicomBlock, dicomTags: dicomTags },
      dicomRef: dicomBlock === null && sopUid ? { studyUid: r.tile.study.studyInstanceUid, seriesUid: r.tile.series.seriesInstanceUid, sopUid } : null,
      cropRect: crop,
      modality: r.tile.series.modality,
      initial,
      request,
    });
    } finally {
      exportOpeningRef.current = false;
    }
  };
  /** 焼き込む階調。VOI LUT は画像ごとの表を使い、値の単位が SUV なら表の入力の単位へ戻す。 */
  const exportTone = (tid: string, imageId: string): ToneRender | null => {
    const tone = queryViewerCommand(tid, (c) => c.getToneRender());
    if (tone?.kind !== "voilut") return tone ?? null;
    return { kind: "voilut", lut: voiLutOf(imageId) ?? tone.lut, scale: suvForImageId(imageId)?.scale };
  };
  const readExportSource = async (tid: string, modality: string | null): Promise<PixelSource | null> => {
    const element = tileViewportElement(tid);
    const imageId = (getEnabledElement(element!)?.viewport as unknown as { getCurrentImageId?: () => string } | undefined)?.getCurrentImageId?.();
    if (!imageId) return null;
    const plane = metaData.get("imagePlaneModule", imageId) as { rowPixelSpacing?: number; columnPixelSpacing?: number } | undefined;
    const pixelSpacing = nativePixelSpacing(modality, plane?.rowPixelSpacing, plane?.columnPixelSpacing);
    const img = cache.getImage(imageId);
    if (img?.color) {
      const px = img.getPixelData() as ArrayLike<number>;
      const w = img.columns, h = img.rows;
      const comps = Math.round(px.length / (w * h));
      const rgb = new Uint8Array(w * h * 3);
      for (let i = 0; i < w * h; i++) { rgb[i * 3] = px[i * comps]; rgb[i * 3 + 1] = px[i * comps + 1]; rgb[i * 3 + 2] = px[i * comps + 2]; }
      return { kind: "rgb", rgb, width: w, height: h, pixelSpacing };
    }
    const slice = await readModalitySlice(imageId);
    if (!slice) return null;
    const vs = queryViewerCommand(tid, (c) => c.getViewState());
    const lut = vs?.colormap ? queryViewerCommand(tid, (c) => c.getLutData()) : null;
    return {
      kind: "gray",
      values: slice.values,
      width: slice.width,
      height: slice.height,
      unit: slice.unit,
      window: vs && vs.windowWidth > 0 ? windowInPixelUnit({ center: vs.windowCenter, width: vs.windowWidth }, suvForImageId(imageId)?.scale) : null,
      invert: vs?.invert ?? false,
      lut: lut ?? null,
      tone: exportTone(tid, imageId),
      pixelSpacing,
    };
  };
  // シリーズ全体の書き出し。W/L・反転・LUT は、ここ（開始時）で 1 度だけ取って全枚で固定する。
  const saveExportedSeries = async (
    ie: NonNullable<typeof imageExport>, sel: ExportSelection, ctl: { isCancelled: () => boolean; onProgress: (done: number, total: number) => void },
  ): Promise<SeriesSaveResult> => {
    const ser = ie.series;
    const d = desktop();
    const meta = { modality: ie.meta.modality, seriesNumber: ie.meta.seriesNumber };
    const vs = queryViewerCommand(ie.tileId, (c) => c.getViewState());
    if (sel.format === "dicom") {
      // 窓は開始時に 1 度だけ決めて、全枚で同じ値を渡す。SOP は重複なく並べる（XA の多フレームは 1 ファイル）。
      const tile = patient.tiles.find((tl) => tl.id === ie.tileId);
      if (!ser || !tile || !d?.exportFolderBegin) return { ok: false, error: "series" };
      const { sops, missing } = uniqueSopIds(ser.ids, sopOfImageId);
      if (missing > 0 || sops.length === 0) return { ok: false, error: "unreadable image" };
      const win = vs && isUsableWindow(vs) ? { windowCenter: vs.windowCenter, windowWidth: vs.windowWidth, invert: vs.invert ?? false } : null;
      if (sel.dicomDisplay === "tags" && !win) return { ok: false, error: "window" };
      const display = sel.dicomDisplay === "tags" ? win : null;
      const b = await d.exportFolderBegin({ baseName: seriesFolderName(meta) });
      if (!b.ok) return b.reason === "canceled" ? { ok: false, canceled: true } : { ok: false, error: b.reason };
      const sink = createFolderSink(d, b.token);
      try {
        const r = await runDicomSeriesExport({
          sops, instanceNumbers: sops.map((sop) => ser.instanceBySop.get(sop) ?? null), display, meta,
          fetchDicom: (sop, disp) => fetchViewDicom({ studyUid: tile.study.studyInstanceUid, seriesUid: tile.series.seriesInstanceUid, sopUid: sop, display: disp }),
          isCancelled: ctl.isCancelled, onProgress: ctl.onProgress, sink,
        });
        return r.status === "done" ? { ok: true, count: r.written, location: b.displayPath } : { ok: false, canceled: true };
      } catch (e) {
        return { ok: false, error: t("imgExport.series.failedAt", { msg: e instanceof Error ? e.message : String(e) }) };
      }
    }
    if (!ser || (sel.content !== "pixels" && sel.content !== "values")) return { ok: false, error: "series" };
    const lut = vs?.colormap ? queryViewerCommand(ie.tileId, (c) => c.getLutData()) : null;
    // SUV の係数はシリーズ単位なので、先頭の画像で決める。
    const win = vs && vs.windowWidth > 0 ? windowInPixelUnit({ center: vs.windowCenter, width: vs.windowWidth }, suvForImageId(ser.ids[0])?.scale) : null;
    let sink;
    let location: string | undefined;
    if (d?.exportFolderBegin) {
      const b = await d.exportFolderBegin({ baseName: seriesFolderName(meta) });
      if (!b.ok) return b.reason === "canceled" ? { ok: false, canceled: true } : { ok: false, error: b.reason };
      sink = createFolderSink(d, b.token);
      location = b.displayPath;
    } else {
      sink = createZipSink((zip) => downloadBytes(zip, `${seriesFolderName(meta)}.zip`, "application/zip"));
    }
    try {
      const r = await runSeriesExport({
        ids: ser.ids,
        instanceNumbers: ser.ids.map((id) => {
          // 読み込み前の画像は sopCommonModule が答えないので、URL から取る（外れると名前が通し番号に落ちる）
          const sop = sopOfImageId(id);
          return sop ? ser.instanceBySop.get(sop) ?? null : null;
        }),
        content: sel.content, format: sel.format, quality: sel.quality, scale: sel.scale,
        window: win ? { windowCenter: win.center, windowWidth: win.width, invert: vs?.invert ?? false } : null,
        lut: lut ?? null,
        toneOf: (id) => exportTone(ie.tileId, id),
        meta,
        readSlice: async (id) => {
          const slice = await readModalitySlice(id);
          if (!slice) return null;
          const plane = metaData.get("imagePlaneModule", id) as { rowPixelSpacing?: number; columnPixelSpacing?: number } | undefined;
          return { ...slice, pixelSpacing: nativePixelSpacing(ie.modality, plane?.rowPixelSpacing, plane?.columnPixelSpacing) };
        },
        aiStamp: isAiStampedTile(tileViewportElement(ie.tileId)),
        isCancelled: ctl.isCancelled, onProgress: ctl.onProgress, sink,
      });
      return r.status === "done" ? { ok: true, count: r.written, location, width: r.width, height: r.height, pixelSpacingWritten: r.pixelSpacingWritten } : { ok: false, canceled: true };
    } catch (e) {
      return { ok: false, error: t("imgExport.series.failedAt", { msg: e instanceof Error ? e.message : String(e) }) };
    }
  };
  // DICOM の 1 枚。表示状態は保存の時点の窓（モーダルなので開いた時点と同じ）。
  const readExportDicom = async (ie: NonNullable<typeof imageExport>, display: DicomDisplay): Promise<Uint8Array> => {
    if (!ie.dicomRef) throw new Error("unreadable image");
    const vs = queryViewerCommand(ie.tileId, (c) => c.getViewState());
    if (display === "tags" && !(vs && isUsableWindow(vs))) throw new Error("window");
    return fetchViewDicom({
      ...ie.dicomRef,
      display: display === "tags" && vs ? { windowCenter: vs.windowCenter, windowWidth: vs.windowWidth, invert: vs.invert ?? false } : null,
    });
  };
  const saveExportedImage = async (bytes: Uint8Array, name: string, format: ExportFormat): Promise<ExportSaveResult> => {
    const d = desktop();
    if (d?.saveFile) {
      const ext = exportExtension(format);
      const r = await d.saveFile({ defaultName: name, bytes, filters: [{ name: ext.toUpperCase(), extensions: [ext] }] });
      return r.ok ? { ok: true } : r;
    }
    downloadBytes(bytes, name, exportMime(format));
    return { ok: true };
  };
  // 動画（MP4）の書き出し。対象のタイルの決め方は画像の書き出しと同じ。コマは原寸の画素から作り、画面は動かさない。
  const [movieExport, setMovieExport] = useState<{ tileId: string; source: MovieSource; block: MovieBlock | null; meta: { modality?: string | null; seriesNumber?: number | null } } | null>(null);
  const openMovieExport = (tileId?: string) => {
    // 対象は選択中か最後に触ったタイル。時間方向に連結したタイルは通す（並びは 1 本の時相の軸として読める）。
    const tid = tileId ?? resolveRoiEditTarget();
    const tile = patient.tiles.find((tl) => tl.id === tid);
    if (!tid || !tile) { notify(t("saveSc.pickTile")); return; }
    if (tile.transient) { notify(t("series.transient.disabled")); return; }
    if (tile.concat && tile.concat.axis !== "t") { notify(t("movieExport.unavailable.concat")); return; }
    if (tile.instances.some(isVideoInstance)) { notify(t("saveSc.video")); return; }
    const snapshot = snapshotTile(tid, tile.series.modality);
    if (!snapshot) { notify(t("saveSc.captureFailed")); return; }
    const r = { tile, snapshot };
    const source = getSeriesCommands(tid)?.getMovieSource();
    if (!source) { notify(t("saveSc.pickTile")); return; }
    const vs = queryViewerCommand(tid, (c) => c.getViewState());
    const img = cache.getImage(movieDisplayedId(source) ?? "");
    const block: MovieBlock | null = source.blocked
      ?? (source.ids.length < 2 ? "single"
        : r.snapshot.overlay ? "overlay"
        : img?.color === true ? "color"
        : !img || !vs?.visibleRegion ? "view"
        : !movieFrameGeometry(vs.visibleRegion.corners, img.columns, img.rows, false) ? "rotation"
        // 合成表示と SUV 校正の併用は、係数が二重に掛からないことを確かめるまで選ばせない。
        : source.synthetic && suvForImageId(movieDisplayedId(source)) ? "suv-synthetic"
        : null);
    setMovieExport({ tileId: tid, source, block, meta: { modality: r.tile.series.modality, seriesNumber: r.tile.series.seriesNumber } });
  };
  /** 1 枚分の画素を、画面と同じ向き・範囲に並べ替える関数（表示状態はこの時点の値で固定）。 */
  const movieOrienter = (tid: string, crop: boolean) => {
    const corners = queryViewerCommand(tid, (c) => c.getViewState())?.visibleRegion?.corners ?? null;
    return (slice: SeriesSlice, id: string): SeriesSlice => {
      const g = movieFrameGeometry(corners, slice.width, slice.height, crop);
      if (!g) throw new Error("view");
      const plane = metaData.get("imagePlaneModule", id) as { rowPixelSpacing?: number; columnPixelSpacing?: number } | undefined;
      return evenSlice(orientSlice(slice, g, plane?.rowPixelSpacing && plane.columnPixelSpacing ? [plane.rowPixelSpacing, plane.columnPixelSpacing] : null));
    };
  };
  /** 窓（W/L）・反転・LUT。開始時に 1 度だけ取り、全コマで同じ値を使う。 */
  const movieDisplay = (me: NonNullable<typeof movieExport>) => {
    const vs = queryViewerCommand(me.tileId, (c) => c.getViewState());
    const lut = vs?.colormap ? queryViewerCommand(me.tileId, (c) => c.getLutData()) : null;
    const win = vs && vs.windowWidth > 0 ? windowInPixelUnit({ center: vs.windowCenter, width: vs.windowWidth }, suvForImageId(movieDisplayedId(me.source))?.scale) : null;
    return { win, invert: vs?.invert ?? false, lut: lut ?? null, toneOf: (id: string) => exportTone(me.tileId, id) };
  };
  const movieIds = (me: NonNullable<typeof movieExport>, direction: MovieDirection): string[] =>
    direction === "phase" ? me.source.phase?.ids ?? [] : me.source.ids;
  const renderMoviePreview = async (me: NonNullable<typeof movieExport>, o: { direction: MovieDirection; index: number; crop: boolean; scale: number }): Promise<MoviePreview | null> => {
    const id = movieIds(me, o.direction)[o.index];
    const read = id ? await readModalitySlice(id) : null;
    if (!id || !read) return null;
    const slice = movieOrienter(me.tileId, o.crop)({ ...read, pixelSpacing: null }, id);
    const d = movieDisplay(me);
    const { bytes, mime } = await buildExportBytes({
      selection: { ...DEFAULT_SELECTION, content: "pixels", format: "png", scale: o.scale, include: { roi: false, text: false, orient: false, colorbar: false }, crop: false },
      screenUrl: null, screenPixelSpacing: null, aiStamp: isAiStampedTile(tileViewportElement(me.tileId)),
      source: { kind: "gray", values: slice.values, width: slice.width, height: slice.height, unit: slice.unit, window: d.win, invert: d.invert, lut: d.lut, tone: d.toneOf(id), pixelSpacing: null },
    });
    return { url: bytesToDataUrl(bytes, mime), width: slice.width * o.scale, height: slice.height * o.scale };
  };
  const saveMovieBytes = async (bytes: Uint8Array, name: string, ext: "mp4" | "zip"): Promise<{ ok: boolean }> => {
    const d = desktop();
    if (d?.saveFile) return { ok: (await d.saveFile({ defaultName: name, bytes, filters: [{ name: ext.toUpperCase(), extensions: [ext] }] })).ok };
    downloadBytes(bytes, name, ext === "mp4" ? "video/mp4" : "application/zip");
    return { ok: true };
  };
  const runMovieExport = async (
    me: NonNullable<typeof movieExport>, o: MovieExportOptions,
    ctl: { isCancelled: () => boolean; onProgress: (done: number, total: number) => void; onEncoding: () => void },
  ): Promise<MovieRunResult> => {
    const all = movieIds(me, o.direction);
    const ids = o.indices.map((i) => all[i]);
    const d = movieDisplay(me);
    const orient = movieOrienter(me.tileId, o.crop);
    const sameSize = movieSizeGuard((n) => t("movieExport.sizeMismatch", { n }));
    const sink = createMovieSink({
      fps: o.fps, maxBytes: WEB_SERIES_MAX_BYTES, encode: encodeFramesMp4, onEncoding: ctl.onEncoding,
      save: (mp4) => saveMovieBytes(mp4, movieFileName(me.meta, "mp4", o.direction), "mp4"),
    });
    try {
      const r = await runSeriesExport({
        ids, content: "pixels", format: "png", quality: 100, scale: o.scale,
        window: d.win ? { windowCenter: d.win.center, windowWidth: d.win.width, invert: d.invert } : null,
        lut: d.lut, meta: me.meta, names: movieFrameNames(ids.length),
        readSlice: async (id) => {
          const slice = await readModalitySlice(id);
          return slice ? { ...slice, pixelSpacing: null } : null;
        },
        transform: (slice, i) => sameSize(orient(slice, ids[i]), i),
        aiStamp: isAiStampedTile(tileViewportElement(me.tileId)),
        isCancelled: ctl.isCancelled, onProgress: ctl.onProgress, sink,
      });
      if (r.status !== "done") return { ok: false, canceled: true };
    } catch (e) {
      return { ok: false, error: t("imgExport.series.failedAt", { msg: e instanceof Error ? e.message : String(e) }) };
    }
    const out = sink.outcome();
    if (out?.kind === "saved") return { ok: true };
    if (out?.kind === "save-canceled") return { ok: false, canceled: true };
    if (out?.kind === "needs-ffmpeg") return { ok: false, needsFfmpeg: true, zip: out.zip };
    return { ok: false, error: t("movieExport.encodeFailed", { status: out?.kind === "encode-failed" && out.status ? String(out.status) : "-" }) };
  };
  const [printJob, setPrintJob] = useState<PrintJob | null>(null);
  // 印刷の対象（画面の割り付け。単独表示中はその 1 枚）を、いまの見えのまま撮る。
  const preparePrint = (): PrintJob | null => {
    const shown = soloTileId ? patient.tiles.filter((tl) => tl.id === soloTileId) : patient.tiles;
    if (shown.length === 0) return null;
    const printCols = soloTileId ? 1 : cols;
    const target = soloTileId ?? resolveRoiEditTarget();
    // 全患者を並べる表示では枠の患者情報が空なので、タイルの検査から取る。
    const patientOf = (tl: Tile) => [fmtPN(tl.study.patientName ?? "") || t("print.noName"), tl.study.patientId ? `ID: ${tl.study.patientId}` : ""].filter(Boolean).join("　");
    const keyTile = shown.find((tl) => tl.id === target) ?? shown[0];
    return {
      keyStudy: isVirtualTile(keyTile) ? null : { studyInstanceUid: keyTile.study.studyInstanceUid, patient: patientOf(keyTile) },
      tiles: shown.map((tl) => ({
        id: tl.id,
        caption: [formatDicomDate(tl.study.studyDate ?? ""), tl.series.modality, tl.series.seriesDescription].filter(Boolean).join("  "),
        patient: patientOf(tl),
        snapshot: isVirtualTile(tl) || tl.instances.some(isVideoInstance) ? null : snapshotTile(tl.id, tl.series.modality),
      })),
      rows: soloTileId ? 1 : rows > 0 ? rows : Math.max(1, Math.ceil(shown.length / printCols)),
      cols: printCols,
      currentId: shown.some((tl) => tl.id === target) ? target : null,
    };
  };
  // 外部 AI クライアントが依頼した画素置換の窓。
  const [mcpReplace, setMcpReplace] = useState<(MaskReplaceRequest & { onResult: (r: MaskReplaceReply) => void }) | null>(null);
  // プラグインの派生シリーズ保存の確認（H4b）。保存は同意が取れてから実行する。
  const [pluginSave, setPluginSave] = useState<{
    request: PluginSaveRequest;
    onDecide: (accepted: boolean) => void;
  } | null>(null);
  const [lutOpen, setLutOpen] = useState(false);
  const [presetsOpen, setPresetsOpen] = useState(false);
  // 操作/計測ツール（左ドラッグ割当）。グローバル（タブ内全タイル）に適用。既定 W/L。
  const [activeTool, setActiveTool] = useState<string>(TOOL_IDS.windowLevel);
  const brushActiveRef = useRef(false);
  brushActiveRef.current = activeTool === TOOL_IDS.brush || activeTool === TOOL_IDS.eraser;
  const [toolbarCustomizeOpen, setToolbarCustomizeOpen] = useState(false);
  // ROI マネージャ（右サイドパネル）の表示。
  const [showRoiMgr, setShowRoiMgr] = useState(false);
  // 未実装メニューの「近日対応」トースト。
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | null>(null);
  const comingSoon = useCallback(
    (name: string) => {
      setToast(t("main.viewer.comingSoon", { name }));
      if (toastTimer.current) window.clearTimeout(toastTimer.current);
      toastTimer.current = window.setTimeout(() => setToast(null), 2500);
    },
    [t],
  );
  const notify = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2500);
  }, []);
  // ── キー画像: 表示中のシリーズに次（前）が無いとき、スタディ内の次（前）のシリーズのキー画像へ進む ──
  // 進み先のシリーズがすでにタイルにあればそれを選択し、無ければ現在のタイルの隣に足して開く。
  // 開き終わる前に「見せて」を送ると受け手がおらず黙って消える（SeriesViewer のスタックも未構築のことがある）ので、
  // 表示中の画像が狙いの SOP・フレームになるまで送り直す（最長 KEY_OPEN_TIMEOUT_MS）。
  const keyJumpBusy = useRef(false);
  const keyJumpLatest = useRef({ onInsertAdjacent, onToggleSolo, soloTileId, hasSelection: selectedIds.size > 0, notify, t });
  keyJumpLatest.current = { onInsertAdjacent, onToggleSolo, soloTileId, hasSelection: selectedIds.size > 0, notify, t };
  const goKeySeries = useCallback(async (tile: Tile, dir: 1 | -1) => {
    if (keyJumpBusy.current) return;
    keyJumpBusy.current = true;
    const { notify: say, t: tr } = keyJumpLatest.current;
    try {
      const studyUid = tile.study.studyInstanceUid;
      if (isVirtualTile(tile)) { say(tr("keyImage.unavailable")); return; }
      const entries = getCachedKeyImages(studyUid);
      const list = await fetchSeries(studyUid);
      const nextUid = nextKeySeries(entries, orderSeriesUids(list), tile.series.seriesInstanceUid, dir);
      const nextSeries = list.find((s) => s.seriesInstanceUid === nextUid);
      if (!nextUid || !nextSeries) { say(tr(entries.length === 0 ? "keyImage.none" : dir === 1 ? "keyImage.noNext" : "keyImage.noPrev")); return; }
      const insts = await fetchInstances(studyUid, nextUid);
      const key = pickKeyInSeries(entries, nextUid, new Map(insts.map((i) => [i.sopInstanceUid, i.instanceNumber])), dir);
      if (!key) return;
      const pk = derivePatientKey(tile.study);
      let target = tilesRef.current.find((tl) => !isVirtualTile(tl) && tl.study.studyInstanceUid === studyUid && tl.series.seriesInstanceUid === nextUid);
      if (!target) {
        await keyJumpLatest.current.onInsertAdjacent(pk, tile.id, dir === -1, tile.study, nextSeries);
        target = { id: tileIdFor(studyUid, nextUid) } as Tile;
      }
      const tileId = target.id;
      // 以降の ] [ K の宛先を移った先のタイルにする（宛先は resolveRoiEditTarget: 選択が 1 つ → 最後に触ったタイル）。
      // 選択があるときだけ選択を移す（選択が無い利用者に、新しく選択状態を作らない）。
      noteFocusedTile(tileId);
      setFocusedTileId(tileId);
      if (keyJumpLatest.current.hasSelection) setSelectedIds(new Set([tileId]));
      const solo = keyJumpLatest.current.soloTileId;
      if (solo && solo !== tileId) keyJumpLatest.current.onToggleSolo(pk, tileId);
      const frame0 = key.frameNumber == null ? null : key.frameNumber - 1;
      const deadline = Date.now() + KEY_OPEN_TIMEOUT_MS;
      for (;;) {
        if (hasRevealSeries(nextUid)) emitRoiReveal({ sopInstanceUid: key.sopInstanceUid, frame: frame0, seriesUid: nextUid });
        const shown = getSeriesCommands(tileId)?.currentKeyRef() ?? null;
        if (shown && shown.sopInstanceUid === key.sopInstanceUid && shown.frame0 === frame0) break;
        if (Date.now() > deadline) { say(tr("keyImage.openTimeout")); return; }
        await new Promise((r) => window.setTimeout(r, 150));
      }
      say(tr("keyImage.movedSeries", { name: nextSeries.seriesDescription || `#${nextSeries.seriesNumber ?? ""}` }));
    } catch (e) {
      say(tr("keyImage.failed", { msg: String(e) }));
    } finally {
      keyJumpBusy.current = false;
    }
  }, []);
  // ビューポート側（Viewer2D）からの理由トースト（例: 非規則ボリュームで 3D ツール不可）。
  useEffect(() => subscribeToast((msg) => {
    setToast(msg);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 3000);
  }), []);
  // マスク（labelmap）の既定スタイル・計測 ROI の既定スタイル・ROI 統計の表示モードを環境設定から適用。
  // 環境設定はメイン画面で変わり、この窓は別の窓なので、**開いたときと、窓がフォーカスを得たとき**に読み直す
  // （再読み込みなしで文字サイズなどが変わる）。
  useEffect(() => {
    const apply = () => {
      fetchSettings()
        .then((m) => {
          const op = Number(m["viewer.maskFillOpacity"]);
          const ow = Number(m["viewer.maskOutlineWidth"]);
          applyGlobalLabelmapStyle({
            fillAlpha: Number.isFinite(op) ? Math.min(1, Math.max(0, op / 100)) : 0.5,
            outlineWidth: Number.isFinite(ow) ? ow : 1,
          });
          // 計測 ROI（annotation）の既定色・線幅・文字サイズ・書体。
          const lw = Number(m["roi.defaultLineWidth"]);
          applyGlobalAnnotationStyle({
            colorHex: m["roi.defaultColor"] || "#ffff00",
            lineWidth: Number.isFinite(lw) && lw > 0 ? lw : 1,
            ...parseAnnotationFont(m),
          });
          setRoiDefaultName(m["roi.defaultName"]);
          // ROI 統計の表示モード（出す場所・詳しさ・選択中のみ・名前）。
          setRoiStatsDisplay(parseRoiStatsDisplay(m));
          // すでに描かれている注釈にも文字の変更を効かせる。
          renderAnnotations();
        })
        .catch(() => {
          /* 既定のまま */
        });
    };
    apply();
    window.addEventListener("focus", apply);
    return () => window.removeEventListener("focus", apply);
  }, []);
  // 別ウィンドウ（ROI 特徴量の画面）からの「このスライスを見せて」を受ける。
  useEffect(() => installRoiRevealReceiver(), []);
  // 目印（点の ROI）を 3D ビューアから使う橋。タイルの一覧は呼ばれた時点のものを使う。
  const pointHostRef = useRef<ReturnType<typeof installPointHost> | null>(null);
  const pointTilesRef = useRef<string[]>([]);
  pointTilesRef.current = patient.tiles.map((tl) => tl.id);
  useEffect(() => {
    const h = installPointHost(
      () => pointTilesRef.current,
      (uid) => {
        const refId = annotationByUid(uid)?.metadata?.referencedImageId as string | undefined;
        const sop = refId ? sopOfImageId(refId) : undefined;
        if (refId && sop) emitRoiReveal({ sopInstanceUid: sop, frame: frameOfImageId(refId) });
      },
    );
    pointHostRef.current = h;
    return () => {
      pointHostRef.current = null;
      h.dispose();
    };
  }, []);

  // ROI 統計: 計算のイベント購読と、表示モード/選択に追従する textBox の出し分け。
  useEffect(() => {
    const offWatch = installRoiStatsWatcher();
    const offDisplay = installRoiStatsDisplayWatcher();
    const offProposal = installRoiProposalWatcher();
    return () => {
      offProposal();
      offWatch();
      offDisplay();
    };
  }, []);
  // 校正が変われば統計は嘘になる。SUV 校正の変更で全 ROI を再計算させる
  // （`roiPersistence.ts` の「古い統計を持ち回らない」と同じ方針）。
  useEffect(() => subscribeSuvStore(() => invalidateAllRoiStats()), []);
  // 3D を開いたまま校正が変わったら、3D のコンテキストの校正だけを書き換えて知らせる（3D は帯で知らせ、［読み直す］で画素だけ換算し直す）。
  useEffect(
    () =>
      subscribeSuvStore(() => {
        const ctx = parseViewer3dCtx<Viewer3DCtxLike>(localStorage.getItem(VIEWER3D_CTX_KEY));
        const uid = ctx?.series?.seriesInstanceUid;
        if (!ctx || !uid || ctx.concat) return;
        const suv = getSuv(uid);
        const cal = suv ? { scale: suv.scale, unit: suv.unit, type: suv.type } : undefined;
        if (!viewer3dCalChanged(ctx.cal, cal)) return;
        writeViewer3dContext({ ...ctx, cal, calOrigin: "sync" });
      }),
    [],
  );
  // XA の空間校正（カテーテル・定規）が変わったら ROI の統計も作り直す（長さ・面積の単位と値が変わる）
  useEffect(() => subscribeXaCalibration(() => invalidateAllRoiStats()), []);
  /**
   * seriesUid → studyUid（H10 / H21 で `studyUid` 省略時に使う）。
   *
   * <p>★ **この患者セッションで開いているタイルからしか引かない。** 総当たりで探しに行くと、
   * プラグインが患者を跨いで読めてしまう（患者の取り違えは黙って起きる種類の事故）。
   */
  const studyUidOfSeries = useCallback(
    (seriesUid: string): string | undefined => {
      for (const tile of tilesRef.current) {
        // 一時タイルの合成 UID は保管庫に無い。解決すると backend への問い合わせが 404 で落ちる。
        if (tile.transient) continue;
        if (tile.series.seriesInstanceUid === seriesUid) return tile.study.studyInstanceUid;
      }
      return undefined;
    },
    [],
  );

  /**
   * 保存の同意を取る（H4b / H9 / H22 / H23 共通）。**抑止不可**。
   *
   * <p>同じダイアログを 4 か所で開くので、Promise 1 個に畳んである。
   * ここを通さずに保管庫へ書く経路をプラグインに与えない。
   */
  const confirmPluginSave = useCallback(
    (request: PluginSaveRequest): Promise<boolean> =>
      new Promise((resolve) => {
        setPluginSave({
          request,
          onDecide: (accepted) => {
            setPluginSave(null);
            resolve(accepted);
          },
        });
      }),
    [],
  );

  // ツールはグローバルモード（タブ内全タイルへ適用）。使用回数に数えるのは利用者の操作（actions.setTool）だけ。
  const applyTool = useCallback(
    (toolName: string) => {
      setActiveTool(toolName);
      runViewerCommand(patient.tiles.map((tl) => tl.id), (c) => c.setActiveTool(toolName));
    },
    [patient.tiles],
  );

  const actions = useMemo<ViewerActions>(
    () => ({
      fit: () => runViewerCommand(resolveTargets(), (c) => c.fit()),
      reset: () => {
        runViewerCommand(resolveTargets(), (c) => c.reset());
        // リセット時は Fusion オーバーレイも解除する。
        resolveTargets().forEach((id) => {
          const tile = patient.tiles.find((tl) => tl.id === id);
          if (tile?.fusion) onSetFusion(patient.patientKey, id, undefined);
        });
      },
      rotate90: () => runViewerCommand(resolveTargets(), (c) => c.rotate90()),
      flipH: () => runViewerCommand(resolveTargets(), (c) => c.flipH()),
      flipV: () => runViewerCommand(resolveTargets(), (c) => c.flipV()),
      invert: () => runViewerCommand(resolveTargets(), (c) => c.invert()),
      undo: () => runViewerCommand(resolveTargets(), (c) => c.undo()),
      redo: () => runViewerCommand(resolveTargets(), (c) => c.redo()),
      setWindowLevel: (cc, ww) => runViewerCommand(resolveTargets(), (c) => c.setWindowLevel(cc, ww)),
      resetWindow: () => runViewerCommand(resolveTargets(), (c) => c.resetWindow()),
      // 問い合わせ系（プラグイン host API H1/H2）。対象の解決は命令系と同一（選択→無ければ全）。
      // 未登録タイル（fusion 子・アンマウント途中）は queryViewerCommand が null を返すので落ちる。
      // H10 / H21: ボリュームの読み出しと位置合わせ。実装は `plugins/pluginVolumeApi.ts`
      // （本体の regVolumeLoader / regWorkerClient をそのまま使う。計算をここに書かない）。
      loadVolume: (ref, onProgress) => {
        if (isTransientSeriesUid(ref?.seriesUid)) return Promise.reject(new Error(TRANSIENT_REF_ERROR));
        return loadPluginVolume(mode, studyUidOfSeries, ref, onProgress);
      },
      estimateVolume: (ref) => {
        if (isTransientSeriesUid(ref?.seriesUid)) return Promise.reject(new Error(TRANSIENT_REF_ERROR));
        return estimatePluginVolume(mode, studyUidOfSeries, ref);
      },
      // H42: 開いていない XA シリーズの幾何と 1 フレーム（loadVolume は IPP の無い XA シネに使えない）。
      readXaSeries: (ref) => readXaSeriesInfo(mode, studyUidOfSeries, ref),
      readXaSeriesFrame: (ref, frameIndex) => readXaSeriesFrame(mode, studyUidOfSeries, ref, frameIndex),
      registerVolumes: (req, onProgress) =>
        registerPluginVolumes(mode, studyUidOfSeries, req, onProgress),
      resampleVolume: (source, transform, target) => resamplePluginVolume(source, transform, target),
      projectPoints: (transform, points, target) => projectPluginPoints(transform, points, target),
      // H34: シリーズビューパネルごと貸す（フュージョン重畳込み）。
      // 実シリーズしか出せないので、値ボリュームは H31（mountViewport）を使う。
      mountSeriesPanel: (el, series, opts) =>
        mountSeriesPanel(el, mode, (ref) => studyUidOfSeries(ref.seriesUid) ?? null, series, opts),
      getTargets: () =>
        pluginTargets().flatMap((tileId) => {
          // 2D ビューアが登録していればそれが結論。動画タイルは ViewerCommands を持てないので、
          // H1 だけの登録簿へ落とす（無いと動画シリーズがプラグインから見えなくなる）。
          const info =
            queryViewerCommand(tileId, (c) => c.getTargetInfo()) ?? queryViewerTargetInfo(tileId);
          return info ? [{ tileId, ...info }] : [];
        }),
      getViewState: (tileId) => {
        const id = tileId ?? pluginTargets()[0];
        if (!id) return null;
        const st = queryViewerCommand(id, (c) => c.getViewState());
        return st ? { tileId: id, ...st } : null;
      },
      getStackImageIds: (tileId) => {
        const id = tileId ?? pluginTargets()[0];
        if (!id) return null;
        return queryViewerCommand(id, (c) => c.getStackImageIds()) ?? null;
      },
      getPixelData: async (tileId, opts) => {
        const id = tileId ?? pluginTargets()[0];
        if (!id) return null;
        // queryViewerCommand は同期の戻りしか包めないので、Promise はここで await する
        // （未登録タイルなら null が返るのでそのまま素通し）。
        const pending = queryViewerCommand(id, (c) => c.getPixelData(opts));
        const px = pending ? await pending : null;
        return px ? { tileId: id, ...px } : null;
      },
      // H35: 校正の**値と出自**。tileId 省略時は先頭タイル（H2 / H3 と同じ規約）。
      getSpatialCalibration: (tileId) => {
        const id = tileId ?? pluginTargets()[0];
        if (!id) return null;
        const c = queryViewerCommand(id, (cmd) => cmd.getSpatialCalibration());
        return c ? { tileId: id, ...c } : null;
      },
      // H36: XA の表示状態。**DSA 中かどうかは合成 imageId からは見分けられない**ので、
      // これが無いとプラグインは差分画像を非サブトラクションとして測ってしまう。
      getXaState: (tileId) => {
        const id = tileId ?? pluginTargets()[0];
        if (!id) return null;
        const x = queryViewerCommand(id, (cmd) => cmd.getXaState());
        return x ? { tileId: id, ...x } : null;
      },
      // H40: シネの時間軸。**QFR の造影流速はこれが無いと出せない**（フレーム番号を秒に
      // 直せないので、固定流速の fQFR だけが残る＝文献が「臨床的に不十分」とした側）。
      getXaCine: (tileId) => {
        const id = tileId ?? pluginTargets()[0];
        if (!id) return null;
        const c = queryViewerCommand(id, (cmd) => cmd.getXaCine());
        return c ? { tileId: id, ...c } : null;
      },
      // アンギオのレポート出力の拡張（病変の一覧・多列の表）。受け付ける欄を本体が名指しする。
      getAngioReportFeatures: () => [...ANGIO_REPORT_FEATURES],
      // H41: 投影幾何（撮影角度・SID・SOD）。2 方向の対応付けに要る。読めない理由も渡す。
      getXaGeometry: (tileId) => {
        const id = tileId ?? pluginTargets()[0];
        if (!id) return null;
        const g = queryViewerCommand(id, (cmd) => cmd.getXaGeometry());
        return g ? { tileId: id, ...g } : null;
      },
      // H5: ROI の読み出し。tileId 省略時は**対象タイル全部**を読む（H1〜H4 は「先頭タイル」だが、
      // 時系列の計測ではベースラインと追跡を並べて開くのが普通なので、まとめて読める方が素直）。
      getRois: (tileId) => {
        const ids = tileId ? [tileId] : pluginTargets();
        return ids.flatMap((id) => {
          const rois = queryViewerCommand(id, (c) => c.getRois());
          return (rois ?? []).map((r) => ({ tileId: id, ...r }));
        });
      },
      // H80 / H81: ラベルマップ（Wand・ブラシ）のセグメント。tileId 省略時は**対象タイル全部**（getRois と同じ）。
      listSegments: (tileId) => {
        const ids = tileId ? [tileId] : pluginTargets();
        return ids.flatMap((id) => {
          const segs = queryViewerCommand(id, (c) => c.listSegments());
          return (segs ?? []).map((s) => ({ tileId: id, ...s }));
        });
      },
      loadSegmentMask: async (tileId, segmentationId, segmentIndex) => {
        const id = tileId ?? pluginTargets()[0];
        if (!id) return null;
        return queryViewerCommand(id, (c) => c.loadSegmentMask(segmentationId, segmentIndex)) ?? null;
      },
      subscribeSegments: (listener) => {
        const ev = csToolsEnums.Events;
        return subscribeSegmentChanges(
          eventTarget,
          [ev.SEGMENTATION_MODIFIED, ev.SEGMENTATION_DATA_MODIFIED, ev.SEGMENTATION_ADDED, ev.SEGMENTATION_REMOVED,
            ev.SEGMENTATION_REPRESENTATION_ADDED, ev.SEGMENTATION_REPRESENTATION_REMOVED],
          subscribeRoiMaskStore,
          listener,
        );
      },
      // ROI メタはタイルに依存しない（annotation は本体でグローバル）。登録済みタイルのどれかで解決できればよい。
      getRois3d: () => readRois3d(),
      subscribeRois3d: (listener) => subscribeRois3d(listener),
      getRoiMeta: (roiUid, pluginId) => {
        for (const id of pluginTargets()) {
          const m = queryViewerCommand(id, (c) => c.getRoiMeta(roiUid, pluginId));
          if (m) return m;
        }
        return {};
      },
      setRoiMeta: (roiUid, pluginId, patch) => {
        for (const id of pluginTargets()) {
          if (queryViewerCommand(id, (c) => c.setRoiMeta(roiUid, pluginId, patch))) return true;
        }
        return false;
      },
      // プラグインが作る ROI。pluginId / pluginName は host が入れる（プラグインは名乗れない）。
      createRoi: (tileId, by, req) => {
        const id = tileId ?? pluginTargets()[0];
        const r = id ? queryViewerCommand(id, (c) => c.createRoi(req, by)) : null;
        return r ?? { ok: false, reason: "no-image" };
      },
      proposeRois: async (tileId, by, rois) => {
        const id = tileId ?? pluginTargets()[0];
        return (id ? queryViewerCommand(id, (c) => c.proposeRois(rois, by)) : null) ?? { ok: false, error: "no-image" };
      },
      withdrawRoiProposals: (roiUids, pluginId) =>
        pluginTargets().reduce((n, id) => n + (queryViewerCommand(id, (c) => c.withdrawRoiProposals(roiUids, pluginId)) ?? 0), 0),
      removeCreatedRoi: (roiUid, pluginId) => {
        for (const id of pluginTargets()) {
          if (queryViewerCommand(id, (c) => c.removeCreatedRoi(roiUid, pluginId))) return true;
        }
        return false;
      },
      // ROI 変更の購読。Cornerstone の annotation イベント＋メタ store を束ねて 1 本にする。
      // **何が変わったかは渡さない**（差分を契約にすると本体の内部表現に縛られる）。受け手は読み直す。
      subscribeRois: (listener) => {
        const ev = csToolsEnums.Events;
        const names = [ev.ANNOTATION_ADDED, ev.ANNOTATION_MODIFIED, ev.ANNOTATION_REMOVED].filter(
          Boolean,
        ) as string[];
        const fire = () => {
          try {
            listener();
          } catch {
            /* プラグインの例外で本体を巻き込まない */
          }
        };
        for (const n of names) eventTarget.addEventListener(n, fire);
        const unsubMeta = subscribeRoiMaskStore(fire);
        return () => {
          for (const n of names) eventTarget.removeEventListener(n, fire);
          unsubMeta();
        };
      },
      showOverlay: (tileId, overlay) => {
        const id = tileId ?? pluginTargets()[0];
        if (!id) return false;
        return queryViewerCommand(id, (c) => c.showOverlay(overlay)) ?? false;
      },
      clearOverlay: (tileId) => {
        const ids = tileId ? [tileId] : pluginTargets();
        runViewerCommand(ids, (c) => c.clearOverlay());
      },
      // H65: ラベルの volume を Mask として読み込む。表示だけで保存はしない（保存は H22/H64・確認あり）
      showLabelVolume: async (tileId, req, producer) => {
        const id = tileId ?? pluginTargets()[0];
        if (!id) return { ok: false, error: "no target tile" };
        const label = (req.label?.trim() || producer.name).slice(0, 64);
        const r = (await queryViewerCommand(id, (c) => c.importLabelVolume(req, label))) ?? { ok: false as const, error: "tile is not available" };
        if (r.ok) markLabelVolume(r.segmentationId, producer.id);
        return r;
      },
      removeLabelVolume: (segmentationId, pluginId) => {
        for (const id of pluginTargets()) {
          if (queryViewerCommand(id, (c) => c.removeLabelVolume(segmentationId, pluginId))) return true;
        }
        return false;
      },
      // H4b: プラグインの出力を派生シリーズとして保存する。**必ず確認ダイアログを挟む**
      // （抑止不可）。ここで同意が取れてからタイル側の保存コマンドを呼ぶ。
      saveDerivedSeries: (tileId, req, producer) => {
        const id = tileId ?? pluginTargets()[0];
        if (!id) return Promise.resolve({ ok: false, error: "no target tile" });
        // 保管庫に無い画像を保存の参照にしない（DICOM を書く先の患者・シリーズが無い）。
        if (isTransientTileId(id)) return Promise.resolve({ ok: false, error: TRANSIENT_REF_ERROR });
        // 通らない要求で確認ダイアログを見せない（先にタイル側で検証する）。
        const invalid = queryViewerCommand(id, (c) => c.validateDerivedSeries(req));
        if (invalid) return Promise.resolve({ ok: false, error: invalid });
        return new Promise((resolve) => {
          setPluginSave({
            request: {
              pluginName: producer.name,
              pluginVersion: producer.version,
              seriesDescription: req.seriesDescription,
              instanceCount: req.frames.length,
              mode,
            },
            onDecide: async (accepted) => {
              setPluginSave(null);
              if (!accepted) {
                resolve({ ok: false, cancelled: true });
                return;
              }
              const pending = queryViewerCommand(id, (c) => c.saveDerivedSeries(req, producer));
              resolve(pending ? await pending : { ok: false, error: "tile is not available" });
            },
          });
        });
      },
      // H9: 計測を DICOM SR として保存する。**必ず確認ダイアログを挟む**（抑止不可）。
      // 保存されるのは画像ではなくレポートなので、ダイアログの中身も SR 用に切り替える。
      saveStructuredReport: (tileId, req, producer) => {
        const id = tileId ?? pluginTargets()[0];
        if (!id) return Promise.resolve({ ok: false, error: "no target tile" });
        // 保管庫に無い画像を保存の参照にしない（DICOM を書く先の患者・シリーズが無い）。
        if (isTransientTileId(id)) return Promise.resolve({ ok: false, error: TRANSIENT_REF_ERROR });
        if ((req.groups?.length ?? 0) === 0 && (req.findings?.length ?? 0) === 0) {
          // 中身の無いレポートで同意を求めない。
          return Promise.resolve({ ok: false, error: "groups か findings のどちらかが必要です" });
        }
        return new Promise((resolve) => {
          setPluginSave({
            request: {
              kind: "sr",
              pluginName: producer.name,
              pluginVersion: producer.version,
              seriesDescription: req.seriesDescription ?? "Measurement Report",
              instanceCount: 1,
              groupCount: req.groups?.length ?? 0,
              findingCount: req.findings?.length ?? 0,
              mode,
            },
            onDecide: async (accepted) => {
              setPluginSave(null);
              if (!accepted) {
                resolve({ ok: false, cancelled: true });
                return;
              }
              const pending = queryViewerCommand(id, (c) => c.saveStructuredReport(req, producer));
              resolve(pending ? await pending : { ok: false, error: "tile is not available" });
            },
          });
        });
      },
      // PDF の文書を Encapsulated PDF として保存する。**必ず確認ダイアログを挟む**（抑止不可）。
      saveEncapsulatedPdf: async (tileId, req, producer) => {
        const id = tileId ?? pluginTargets()[0];
        if (!id) return { ok: false, error: "no target tile" };
        if (isTransientTileId(id)) return { ok: false, error: TRANSIENT_REF_ERROR };
        const invalid = invalidPdfDocument(req);
        if (invalid) return { ok: false, error: invalid };
        const accepted = await confirmPluginSave({
          kind: "pdf",
          pluginName: producer.name,
          pluginVersion: producer.version,
          seriesDescription: req.seriesDescription ?? "Report",
          instanceCount: 1,
          documentBytes: req.pdf.byteLength,
          mode,
        });
        if (!accepted) return { ok: false, cancelled: true };
        const pending = queryViewerCommand(id, (c) => c.saveEncapsulatedPdf(req, producer));
        return pending ? await pending : { ok: false, error: "tile is not available" };
      },
      // H22: マスクを DICOM SEG として保存する。**必ず確認ダイアログを挟む**（抑止不可）。
      // 組み立てはダイアログの**前**に済ませる（通らない要求で同意を求めない）。
      saveSegmentation: async (req, producer) => {
        if (isTransientSeriesUid(req?.reference?.seriesUid)) return { ok: false, error: TRANSIENT_REF_ERROR };
        const prepared = await prepareSegExport(mode, studyUidOfSeries, req, producer);
        if (!prepared.ok) return { ok: false, error: prepared.error };
        const accepted = await confirmPluginSave({
          kind: "seg",
          pluginName: producer.name,
          pluginVersion: producer.version,
          seriesDescription: prepared.request.seriesDescription ?? "Segmentation",
          instanceCount: 1,
          segmentCount: prepared.segmentCount,
          mode,
        });
        if (!accepted) return { ok: false, cancelled: true, foregroundVoxels: prepared.foregroundVoxels };
        try {
          const res = await commitSegExport(prepared.request);
          emitDbChanged({ reason: "series-create", studyUids: [prepared.request.studyInstanceUid] });
          return {
            ok: true,
            seriesInstanceUid: res.seriesInstanceUid,
            sopInstanceUid: res.sopInstanceUid,
            foregroundVoxels: prepared.foregroundVoxels,
          };
        } catch (e) {
          return { ok: false, error: String(e) };
        }
      },
      // H23: 線量分布を DICOM RTDOSE として保存する。**必ず確認ダイアログを挟む**（抑止不可）。
      // ⚠ backend が返す「準拠していない点」（RT Plan 参照が無い等）は握り潰さずに返す。
      saveRtDose: async (req, producer) => {
        if (isTransientSeriesUid(req?.reference?.seriesUid)) return { ok: false, error: TRANSIENT_REF_ERROR };
        const prepared = await prepareRtDoseExport(mode, studyUidOfSeries, req, producer);
        if (!prepared.ok) return { ok: false, error: prepared.error };
        const accepted = await confirmPluginSave({
          kind: "rtdose",
          pluginName: producer.name,
          pluginVersion: producer.version,
          seriesDescription: prepared.request.seriesDescription ?? "RT Dose",
          instanceCount: 1,
          frameCount: prepared.frames,
          maxGy: prepared.maxGy,
          filledVoxels: prepared.filledVoxels,
          mode,
        });
        if (!accepted) {
          return {
            ok: false,
            cancelled: true,
            doseGridScaling: prepared.doseGridScaling,
            quantizationErrorGy: prepared.quantizationErrorGy,
            filledVoxels: prepared.filledVoxels,
          };
        }
        try {
          const res = await commitRtDoseExport(prepared.request);
          emitDbChanged({ reason: "series-create", studyUids: [prepared.request.studyInstanceUid] });
          return {
            ok: true,
            seriesInstanceUid: res.seriesInstanceUid,
            sopInstanceUid: res.sopInstanceUid,
            doseGridScaling: prepared.doseGridScaling,
            quantizationErrorGy: prepared.quantizationErrorGy,
            filledVoxels: prepared.filledVoxels,
            warnings: res.warnings ?? [],
          };
        } catch (e) {
          return { ok: false, error: String(e) };
        }
      },
      // H37: アンギオ解析の結果を本体と同じ SR で保存する。**確認は抑止不可**（H4b / H9 と同じ）。
      saveAngioReport: (tileId, req, producer) => {
        const id = tileId ?? pluginTargets()[0];
        if (!id) return Promise.resolve({ ok: false, error: "no target tile" });
        // 保管庫に無い画像を保存の参照にしない（DICOM を書く先の患者・シリーズが無い）。
        if (isTransientTileId(id)) return Promise.resolve({ ok: false, error: TRANSIENT_REF_ERROR });
        return new Promise((resolve) => {
          setPluginSave({
            request: {
              kind: "angio-sr",
              analysisKind: req.kind,
              pluginName: producer.name,
              pluginVersion: producer.version,
              // backend の *SrWriter が付ける SeriesDescription と同じものを見せる。
              seriesDescription: ANGIO_SR_DESCRIPTION[req.kind],
              instanceCount: 1,
              // 病変の一覧（と印の位置）が入るときだけ、その件数を見せる。空の一覧は「無し」と同じ。
              ...(req.kind === "qca" && req.qca.lesions && req.qca.lesions.length > 0
                ? { lesionCount: req.qca.lesions.length }
                : {}),
              mode,
            },
            onDecide: async (accepted) => {
              setPluginSave(null);
              if (!accepted) {
                resolve({ ok: false, cancelled: true });
                return;
              }
              const pending = queryViewerCommand(id, (c) => c.saveAngioReport(req, producer));
              resolve(pending ? await pending : { ok: false, error: "tile is not available" });
            },
          });
        });
      },
      // H38: 表示状態（GSPS）。**確認は抑止不可**（H4b / H9 / H37 と同じ）。
      savePresentationState: (tileId, req, producer) => {
        const id = tileId ?? pluginTargets()[0];
        if (!id) return Promise.resolve({ ok: false, error: "no target tile" });
        // 保管庫に無い画像を保存の参照にしない（DICOM を書く先の患者・シリーズが無い）。
        if (isTransientTileId(id)) return Promise.resolve({ ok: false, error: TRANSIENT_REF_ERROR });
        return new Promise((resolve) => {
          setPluginSave({
            request: {
              kind: "angio-ps",
              pluginName: producer.name,
              pluginVersion: producer.version,
              // backend の writer が入れる SeriesDescription をそのまま見せる。
              seriesDescription: "GRAPHY-Next Presentation State",
              instanceCount: 1,
              mode,
            },
            onDecide: async (accepted) => {
              setPluginSave(null);
              if (!accepted) {
                resolve({ ok: false, cancelled: true });
                return;
              }
              const pending = queryViewerCommand(id, (c) => c.savePresentationState(req, producer));
              resolve(pending ? await pending : { ok: false, error: "tile is not available" });
            },
          });
        });
      },
      // H39: 解析結果をレポートの登録簿へ積む。**DICOM を書かないので確認は出さない**
      // （実際に差し込むのは利用者の操作＝レポート画面の「解析結果を差し込む」）。
      publishAnalysisResult: (tileId, input, producer) => {
        // 🚨 **引数を検証する。** これは third-party（プラグイン）が呼ぶ口なので、
        //    形が違えば「何が違うのか」を返さないと相手は直せない。
        //    実例: H25（旧設計）は `publishAnalysisResult(result)` の 1 引数だった。
        //    そのまま呼ばれると tileId にレコードが入り、タイルが引けず
        //    `tile is not available` と返る——**症状が原因を指さない**（今日 2 度踏んだ型）。
        if (tileId !== undefined && typeof tileId !== "string") {
          return {
            ok: false,
            error:
              "publishAnalysisResult(tileId, input): tileId must be a string or undefined. " +
              "古い 1 引数の署名 publishAnalysisResult(result) で呼んでいませんか。" +
              "studyUid / seriesUid は渡さず、本体が表示中タイルから入れます。",
          };
        }
        if (!input || typeof input !== "object") {
          return { ok: false, error: "publishAnalysisResult(tileId, input): input is required" };
        }
        const id = tileId ?? pluginTargets()[0];
        if (!id) return { ok: false, error: "no target tile" };
        if (isTransientTileId(id)) return { ok: false, error: TRANSIENT_REF_ERROR };
        const viaViewer = queryViewerCommand(id, (c) => c.publishAnalysisResult(input, producer));
        if (viaViewer) return viaViewer;
        // 🚨 **動画タイルは ViewerCommands を持てない**（W/L も画素取得も無い）。ここで諦めると
        //    「動画シリーズの解析結果だけレポートに載せられない」になる——実際に UVS で踏んだ。
        //    H1b の登録簿から study/series と表示中インスタンスを取り、同じ器で積む。
        const target = queryViewerTargetInfo(id);
        if (!target) return { ok: false, error: "tile is not available" };
        // 🔴 参照 SOP は**このタイルが開いているもの**に限る（見ていない画像を参照させない）。
        const bad = (input.sopInstanceUids ?? []).find((sop) => !sop || sop !== target.sopInstanceUid);
        if (bad !== undefined) {
          return { ok: false, error: `referenced SOP is not open in this tile: ${bad ?? "(none)"}` };
        }
        const built = buildPluginAnalysisRecord(
          input,
          { studyUid: target.studyUid, seriesUid: target.seriesUid },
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
      },
      editPresets: () => setPresetsOpen(true),
      applyWlPreset: (preset) => {
        if (!isSetPreset(preset)) {
          emitToast(t("viewer2d.wl.unsetPreset", { name: presetLabel(preset, t) }));
          return;
        }
        // モダリティの違うタイルには、タイル側で当てない。
        runViewerCommand(resolveTargets(), (c) => c.applyWlPreset(preset));
      },
      applyDicomWindow: (index) => runViewerCommand(resolveTargets(), (c) => c.applyDicomWindow(index)),
      // Z 並べ替えはシリーズレベル（seriesCommands）。動画/IPP不在は SeriesViewer 側でブロック。
      sort: (mode) => runSeriesCommand(resolveTargets(), (c) => c.setSortMode(mode)),
      setSlab: (projection) => {
        const ids = resolveTargets();
        // ThickSlab は実シリーズの連続スライスを前提にする（値の画像を投影して「測れる値」に見せない）。
        if (ids.some(isTransientTileId)) notify(t("series.transient.disabled"));
        runSeriesCommand(ids.filter((id) => !isTransientTileId(id)), (c) => c.setSlab(projection));
      },
      setTool: (toolName) => {
        countTool2dUsage(toolName, TOOL_IDS);
        applyTool(toolName);
      },
      setBrushSize: (diameter) => {
        setBrushDiameter(diameter);
        runViewerCommand(patient.tiles.map((tl) => tl.id), (c) => c.setBrushSize(diameter));
      },
      getBrushBounds: () => {
        let found: BrushBounds | null = null;
        runViewerCommand(patient.tiles.map((tl) => tl.id), (c) => { found ??= c.getBrushBounds(); });
        return found;
      },
      setWandTolerance: (tol) => runViewerCommand(patient.tiles.map((tl) => tl.id), (c) => c.setWandTolerance(tol)),
      clearRois: () => {
        // 全消去は破壊的なので確認する。
        if (window.confirm(t("viewer2d.roi.clearConfirm"))) {
          runViewerCommand(resolveTargets(), (c) => c.clearAnnotations("roi"));
        }
      },
      clearMeasurements: () => {
        if (window.confirm(t("viewer2d.measure.clearConfirm"))) {
          runViewerCommand(resolveTargets(), (c) => c.clearAnnotations("measure"));
        }
      },
      convertMeasureToRoi: (measureUid) => {
        // 全患者表示では、操作中のタイルと計測の持ち主のタイルが違いうる。持ち主を優先する。
        const target = roiOwnerTile(measureUid) ?? resolveRoiEditTarget();
        if (!target) { notify(t("roi.paste.noTile")); return; }
        queryViewerCommand(target, (c) => c.convertMeasureToRoi(measureUid));
      },
      // 表示位置の移動（プラグイン H14）。対象タイル省略時は現在の対象。
      goTo: (tileId, dims) => {
        const targets = tileId ? [tileId] : resolveTargets();
        runSeriesCommand(targets, (c) => c.goTo({ z: dims.sliceIndex, c: dims.c, t: dims.t }));
      },
      // ROI の選択（ハイライト）。
      selectRoi: (tileId, roiUid, exclusive) => {
        const targets = tileId ? [tileId] : resolveTargets();
        runViewerCommand(targets, (c) => c.selectRoi(roiUid, exclusive));
      },
      copyRoi: (roiUid) => {
        // 指定が無ければ、選択中の ROI すべて（複数可）。
        const uids = roiUid
          ? [roiUid]
          : selectedAnnotations().map((a) => a.annotationUID as string | undefined).filter((u): u is string => !!u);
        if (uids.length === 0) { notify(t("roi.copy.none")); return; }
        // 貼り付け先は 1 つのタイルなので、患者・タイルが混ざった選択はコピーさせない（黙って一部だけ取らない）。
        if (new Set(uids.map((u) => getRoiMaskMeta(u)?.patientKey).filter(Boolean)).size > 1) { notify(t("roi.copy.crossPatient")); return; }
        const owners = uids.map((u) => roiOwnerTile(u));
        if (new Set(owners.filter(Boolean)).size > 1) { notify(t("roi.copy.crossTile")); return; }
        const target = owners.find(Boolean) ?? resolveRoiEditTarget();
        if (!target) { notify(t("roi.paste.noTile")); return; }
        const n = queryViewerCommand(target, (c) => c.copyRois(uids)) ?? 0;
        if (n === 0) notify(t("roi.copy.failed"));
        else if (n < uids.length) notify(t("roi.copy.partial", { n, m: uids.length - n }));
        else notify(t(n > 1 ? "roi.copy.doneN" : "roi.copy.done", { n }));
      },
      pasteRoi: () => {
        if (!hasClipboardRoi()) { notify(t("roi.paste.empty")); return; }
        const target = resolveRoiEditTarget();
        if (!target) { notify(t("roi.paste.noTile")); return; }
        // 失敗の理由が ThickSlab のときは Viewer2D 側がトーストを出すので、ここでは重ねない。
        if (!queryViewerCommand(target, (c) => c.pasteRoi())) return;
      },
      duplicateRoi: (roiUid) => {
        const target = roiOwnerTile(roiUid) ?? resolveRoiEditTarget();
        if (!target) { notify(t("roi.paste.noTile")); return; }
        if (!queryViewerCommand(target, (c) => c.duplicateRoi(roiUid))) return;
      },
      transferRoi: (roiUid) => {
        const src = roiOwnerTile(roiUid);
        if (!src) { notify(t("roi.paste.noTile")); return; }
        // 宛先: 同じ患者の、ソース以外の実在するシリーズのタイル（一時・連結の合成タイルは保管庫のシリーズでないので除く）。
        const candidates = patient.tiles
          .filter((tl) => tl.id !== src && !isVirtualTile(tl))
          .map((tl) => ({
            id: tl.id,
            label: `${tl.series.seriesNumber ?? ""}${tl.series.seriesNumber != null ? ": " : ""}${tl.series.seriesDescription || tl.series.seriesInstanceUid}`,
            modality: tl.series.modality ?? undefined,
          }));
        if (candidates.length === 0) { notify(t("roi.transfer.noTarget")); return; }
        const meta = getRoiMaskMeta(roiUid);
        setTransferDlg({ uid: roiUid, src, name: meta?.label || roiUid, candidates });
      },
      toggleRoiManager: () => setShowRoiMgr((v) => !v),
      // 選択中の ROI（複数可）へスプライン Fit。対象が無ければ理由を出す（黙って何もしない、を避ける）。
      splineFitSelection: () => {
        const { applied, enabled, locked } = toggleSplineFit(selectedAnnotations());
        if (enabled === null) {
          setToast(t(locked ? "viewer2d.roi.lockedNoChange" : "viewer2d.roi.splineFit.noTarget"));
          if (toastTimer.current) window.clearTimeout(toastTimer.current);
          toastTimer.current = window.setTimeout(() => setToast(null), 2500);
          return;
        }
        renderAnnotations();
        setToast(t(enabled ? "viewer2d.roi.splineFit.applied" : "viewer2d.roi.splineFit.removed", {
          count: String(applied),
        }));
        if (toastTimer.current) window.clearTimeout(toastTimer.current);
        toastTimer.current = window.setTimeout(() => setToast(null), 2500);
      },
      // 選択中の面 ROI（2 つ以上）の間のスライスへ、形状補間で ROI を作る。結果の通知は Viewer2D 側が出す。
      interpolateRois: () => {
        const uids = selectedAnnotations().map((a) => a.annotationUID as string | undefined).filter((u): u is string => !!u);
        if (uids.length < 2) { notify(t("roi.interp.needTwo")); return; }
        const owners = uids.map((u) => roiOwnerTile(u));
        if (new Set(owners.filter(Boolean)).size > 1) { notify(t("roi.interp.crossTile")); return; }
        const target = owners.find(Boolean) ?? resolveRoiEditTarget();
        if (!target) { notify(t("roi.paste.noTile")); return; }
        queryViewerCommand(target, (c) => c.interpolateRois(uids));
      },
      // 選択中の開いたポリゴンライン 2 本を 1 本につなぐ。断るときは理由を出す。
      joinPolylines: () => {
        const r = joinPolylines(selectedAnnotations());
        notify(t(r === "ok" ? "viewer2d.roi.join.done" : r === "locked" ? "viewer2d.roi.lockedNoChange" : r === "image" ? "viewer2d.roi.join.image" : "viewer2d.roi.join.hint"));
      },
      openLut: () => setLutOpen(true),
      // コントラスト調整（W/L）: 対象タイル群の現在 VOI を先頭タイルから読み、ダイアログを開く。
      openWindowLevel: () => {
        const targets = resolveTargets();
        const first = targets[0];
        if (!first) { comingSoon(t("viewer2d.wl.adjust.title")); return; }
        const st = queryViewerCommand(first, (c) => c.getWindowState());
        if (!st) { comingSoon(t("viewer2d.wl.adjust.title")); return; }
        setWlAdjust({ tileIds: targets, imageId: st.imageId, center: st.center, width: st.width });
      },
      // 列のみ指定（行は自動）。ツールバーのレイアウト選択から使う。
      setLayoutCols: (c) => onSetGrid(patient.patientKey, 0, c),
      // Row×Col 指定（0=自動）。メニューのレイアウトサブメニュー/カスタムから使う。
      setLayoutGrid: (rows, cols) => onSetGrid(patient.patientKey, rows, cols),
      toggleRefLines: () => setRefLines((v) => !v),
      toggleToolPanel: () => setPanelVisible((v) => !v),
      toggleScaleBar: () => setScaleBarOn((v) => {
        try { localStorage.setItem(SCALE_BAR_KEY, serializeScaleBarSetting(!v)); } catch { /* 保存できなくても今回は切り替える */ }
        return !v;
      }),
      setSyncTargets: (sync) => resolveTargets().forEach((id) => onSetSync(patient.patientKey, id, sync)),
      comingSoon,
      // 対象（選択→無ければ先頭）タイルのシリーズを ImageJ HyperStack として開く。
      bridgeImageJ: () => {
        const tid = resolveTargets()[0];
        const tile = patient.tiles.find((tl) => tl.id === tid);
        if (!tile) { comingSoon(t("viewer2d.menu.imagej")); return; }
        if (isVirtualTile(tile)) { notify(t(virtualDisabledKey(tile))); return; }
        bridgeImageJHyperStack(
          tile.study.studyInstanceUid,
          tile.series.seriesInstanceUid,
          tile.series.seriesDescription ?? undefined,
        )
          .then((r) => setToast(t("viewer2d.imagej.bridged", { z: r.nZ, c: r.nC, tt: r.nT })))
          .catch((e: unknown) => setToast(t(e instanceof HttpError && e.status === 422 ? "viewer2d.imagej.modalityLut" : "viewer2d.imagej.bridgeFailed")));
        if (toastTimer.current) window.clearTimeout(toastTimer.current);
        toastTimer.current = window.setTimeout(() => setToast(null), 3500);
      },
      // 対象（選択→無ければ先頭）タイルのシリーズで 3D Viewer ウィンドウを開く（MainScreen と同方式）。
      launchViewer3D: () => {
        // タイルを 2 枚以上選んでいれば、選んだシリーズを時相として開く（連結・一時のタイルは除く）。
        const phasePicks = resolveTargets()
          .map((id) => patient.tiles.find((tl) => tl.id === id))
          .filter((tl): tl is NonNullable<typeof tl> => !!tl && !tl.transient && !tl.concat)
          .map((tl) => ({ study: tl.study, series: tl.series }));
        if (selectedIds.size >= 2 && phasePicks.length >= 2) { onOpenPhases(phasePicks); return; }
        const tid = resolveTargets()[0];
        const tile = patient.tiles.find((tl) => tl.id === tid);
        if (!tile) { comingSoon(t("main.toolbar.viewer3d")); return; }
        if (tile.transient) { notify(t("series.transient.disabled")); return; }
        const dims = tileDimsRef.current.get(tile.id);
        if (tile.concat && tile.concat.axis !== "t") { void openConcatWindow(tile.concat, mode, "viewer3d", { c: 0, t: 0 }, t, notify); return; }
        // 時間連結は、表示中の時相の元シリーズをふつうのシリーズとして開く。
        const ph = tile.concat ? phaseLaunchContext(tile.concat, dims?.t ?? 0) : null;
        if (tile.concat && !ph) { notify(t("series.concat.phaseUnavailable")); return; }
        const study = ph?.study ?? tile.study;
        const series = ph?.series ?? tile.series;
        const suv = getSuv(series.seriesInstanceUid);
        const cal = suv ? { scale: suv.scale, unit: suv.unit, type: suv.type } : undefined;
        // 2D で利用者が決めた窓は、3D の初期窓に使う（DICOM・自動の窓は渡さない。校正値の空間へ換算して渡す）。
        const ws = queryViewerCommand(tile.id, (c) => c.getWindowState());
        const win = ws ? adjustedWindowForViewer3d({ center: ws.center, width: ws.width }, ws.source, suv?.scale ?? 1) : undefined;
        const ctx = { study, series, c: dims?.c ?? 0, t: ph ? 0 : dims?.t ?? 0, range: tile.range, cal, calOrigin: "launch", win, phase: ph?.phase, phaseParts: ph && tile.concat ? tile.concat.parts.map((p, i) => ({ study: p.study, series: p.series, label: tile.concat!.labels[i] ?? "" })) : undefined, ts: Date.now() };
        localStorage.setItem("graphy-viewer3d-ctx", JSON.stringify(ctx));
        const d = desktop();
        if (d?.openViewer) void d.openViewer("viewer3d");
        else window.open(`${window.location.pathname}#viewer3d`, "graphy-viewer3d");
      },
      // 対象（選択→無ければ先頭）タイルのシリーズで MPR ウィンドウを開く（MainScreen と同方式）。
      launchMpr: () => {
        const tid = resolveTargets()[0];
        const tile = patient.tiles.find((tl) => tl.id === tid);
        if (!tile) { comingSoon(t("main.toolbar.mpr")); return; }
        if (tile.transient) { notify(t("series.transient.disabled")); return; }
        if (tile.concat && tile.concat.axis !== "t") { void openConcatWindow(tile.concat, mode, "mpr", {}, t, notify); return; }
        const dims = tileDimsRef.current.get(tile.id);
        const ph = tile.concat ? phaseLaunchContext(tile.concat, dims?.t ?? 0) : null;
        if (tile.concat && !ph) { notify(t("series.concat.phaseUnavailable")); return; }
        const ctx = ph
          ? { study: ph.study, series: ph.series, c: dims?.c ?? 0, phase: ph.phase, phaseParts: tile.concat?.parts.map((p, i) => ({ study: p.study, series: p.series, label: tile.concat!.labels[i] ?? "" })), ts: Date.now() }
          : { study: tile.study, series: tile.series, range: tile.range, c: dims?.c ?? 0, t: dims?.t ?? 0, ts: Date.now() };
        localStorage.setItem("graphy-mpr-ctx", JSON.stringify(ctx));
        const d = desktop();
        if (d?.openViewer) void d.openViewer("mpr");
        else window.open(`${window.location.pathname}#mpr`, "graphy-mpr");
      },
      // 対象（選択→無ければ先頭）タイルのシリーズで Slicer ウィンドウを開く（MainScreen と同方式）。
      // 対象タイルのシリーズで仮想内視鏡ウィンドウを開く。連結・範囲つきのタイルは扱わない（黙って全体へ戻さない）。
      launchVirtualEndo: () => {
        const tid = resolveTargets()[0];
        const tile = patient.tiles.find((tl) => tl.id === tid);
        if (!tile) { comingSoon(t("virtualEndo.title")); return; }
        if (tile.transient) { notify(t("series.transient.disabled")); return; }
        if (tile.concat || tile.range) { notify(t("virtualEndo.unsupportedTile")); return; }
        const dims = tileDimsRef.current.get(tile.id);
        openVirtualEndo({ study: tile.study, series: tile.series, c: dims?.c ?? 0, t: dims?.t ?? 0 });
      },
      launchSlicer: () => {
        const tid = resolveTargets()[0];
        const tile = patient.tiles.find((tl) => tl.id === tid);
        if (!tile) { comingSoon(t("main.toolbar.slicer")); return; }
        if (tile.transient) { notify(t("series.transient.disabled")); return; }
        if (tile.concat && tile.concat.axis !== "t") { void openConcatWindow(tile.concat, mode, "slicer", { c: 0, t: 0 }, t, notify); return; }
        const dims = tileDimsRef.current.get(tile.id);
        const ph = tile.concat ? phaseLaunchContext(tile.concat, dims?.t ?? 0) : null;
        if (tile.concat && !ph) { notify(t("series.concat.phaseUnavailable")); return; }
        const ctx = ph
          ? { study: ph.study, series: ph.series, c: dims?.c ?? 0, t: 0, phase: ph.phase, phaseParts: tile.concat?.parts.map((p, i) => ({ study: p.study, series: p.series, label: tile.concat!.labels[i] ?? "" })), ts: Date.now() }
          : { study: tile.study, series: tile.series, range: tile.range, c: dims?.c ?? 0, t: dims?.t ?? 0, ts: Date.now() };
        localStorage.setItem("graphy-slicer-ctx", JSON.stringify(ctx));
        const d = desktop();
        if (d?.openViewer) void d.openViewer("slicer");
        else window.open(`${window.location.pathname}#slicer`, "graphy-slicer");
      },
      // 対象（選択→無ければ先頭）タイルのシリーズで Curved MPR ウィンドウを開く（Slicer と同方式）。
      launchCurvedMpr: () => {
        const tid = resolveTargets()[0];
        const tile = patient.tiles.find((tl) => tl.id === tid);
        if (!tile) { comingSoon(t("curvedMpr.title")); return; }
        if (isVirtualTile(tile)) { notify(t(virtualDisabledKey(tile))); return; }
        const dims = tileDimsRef.current.get(tile.id);
        const ctx = { study: tile.study, series: tile.series, c: dims?.c ?? 0, t: dims?.t ?? 0, ts: Date.now() };
        localStorage.setItem("graphy-curvedmpr-ctx", JSON.stringify(ctx));
        const d = desktop();
        if (d?.openViewer) void d.openViewer("curvedmpr");
        else window.open(`${window.location.pathname}#curvedmpr`, "graphy-curvedmpr");
      },
      // プラグインが中心線を渡して Curved MPR 窓を開く（H73）。開いているタイルのシリーズからしか引かない。
      openCurvedMpr: (spec, producer) =>
        isTransientSeriesUid(spec?.source?.seriesUid)
          ? Promise.resolve({ ok: false, error: TRANSIENT_REF_ERROR })
          : openCurvedMprFromPlugin(spec, producer, studyUidOfSeries),
      // プラグインが視点・クリップ面を渡して 3D 窓を開く。開いているタイルのシリーズからしか引かない。
      // 一時・連結のタイルは resolve が印を付け、検証が理由つきで拒否する。
      openViewer3d: (spec, producer) =>
        isTransientSeriesUid(spec?.source?.seriesUid)
          ? Promise.resolve({ ok: false, error: TRANSIENT_REF_ERROR })
          : openViewer3dFromPlugin(spec, producer, (seriesUid) => {
              // 同じシリーズが普通のタイルにもあれば、一時・連結でないタイルを優先する。
              const same = patient.tiles.filter((tl) => tl.series?.seriesInstanceUid === seriesUid);
              const tile = same.find((tl) => !tl.transient && !tl.concat) ?? same[0];
              if (!tile) return undefined;
              const dims = tileDimsRef.current.get(tile.id);
              return {
                study: tile.study,
                series: tile.series,
                range: tile.range,
                transient: !!tile.transient,
                concat: !!tile.concat,
                c: dims?.c ?? 0,
                t: dims?.t ?? 0,
              };
            }, (tile) => fetchSeriesLayout(tile.study.studyInstanceUid, tile.series.seriesInstanceUid).then((l) => ({ nC: l.nC, nT: l.nT }))),
      // 一時シリーズ: 参照タイルの幾何でプラグインの値を 1 枚のタイル（マップ = C）として開く。出所は host が入れる。
      openTransientSeries: async (spec, producer) => {
        const refId = spec.referenceTileId ?? pluginTargets()[0] ?? tilesRef.current.find((tl) => !tl.transient)?.id;
        const ref = tilesRef.current.find((tl) => tl.id === refId);
        if (ref?.transient) throw new Error(TRANSIENT_REF_ERROR);
        return openTransientTile({
          spec,
          producer,
          ref,
          referenceId: refId,
          addTile: onAddTransientTile,
          removeTile: (tileId) => onRemoveTile(derivePatientKey(ref!.study), tileId),
          getDims: (id) => { const d = tileDimsRef.current.get(id); return d && { c: d.c, z: d.z }; },
        });
      },
      // 対象（選択→無ければ先頭）タイルのシリーズで Histogram 解析ダイアログを開く。
      openHistogram: () => {
        const tid = resolveTargets()[0];
        const tile = patient.tiles.find((tl) => tl.id === tid);
        if (!tile) { comingSoon(t("viewer2d.menu.histogram")); return; }
        if (isVirtualTile(tile)) { notify(t(virtualDisabledKey(tile))); return; }
        const dims = tileDimsRef.current.get(tile.id);
        setHisto({ tile, z: dims?.z ?? 0, c: dims?.c ?? 0, t: dims?.t ?? 0 });
      },
      // 対象（選択→無ければ先頭）タイルのシリーズで値の点検（Probe の点の時間曲線）ダイアログを開く。
      openValueInspector: () => {
        const tid = resolveTargets()[0];
        const tile = patient.tiles.find((tl) => tl.id === tid);
        if (!tile) { comingSoon(t("vi.menu")); return; }
        if (isVirtualTile(tile)) { notify(t(virtualDisabledKey(tile))); return; }
        setValueInsp({ tile });
      },
      // 対象（選択→無ければ先頭）タイルのシリーズでリサンプル・切り抜きダイアログを開く。
      openResample: () => {
        const tid = resolveTargets()[0];
        const tile = patient.tiles.find((tl) => tl.id === tid);
        if (!tile) { comingSoon(t("viewer2d.menu.resample")); return; }
        if (isVirtualTile(tile)) { notify(t(virtualDisabledKey(tile))); return; }
        const dims = tileDimsRef.current.get(tile.id);
        setResample({ tile, c: dims?.c ?? 0, t: dims?.t ?? 0, roiCenter: selectedRoiCenter() });
      },
      // 今の患者のタイル全部を候補に、つなぎ合わせダイアログを開く（2 未満でも開き、理由を出す）。
      openStitch: () => setStitchOpen(true),
      // 対象（選択→無ければ先頭）タイルの**表示中スライス 1 枚**でフーリエ解析ダイアログを開く。
      openFourier: () => {
        const tid = resolveTargets()[0];
        const tile = patient.tiles.find((tl) => tl.id === tid);
        if (!tile) { comingSoon(t("fourier.menu")); return; }
        if (isVirtualTile(tile)) { notify(t(virtualDisabledKey(tile))); return; }
        setFourier({ tileId: tile.id, label: tile.series.seriesDescription || tile.series.seriesInstanceUid });
      },
      // SUV 校正: 対象（選択→無ければ先頭）タイル。PET(Modality=PT) のみ有効。
      openSuv: () => {
        const first = resolveTargets()[0];
        if (!first) { comingSoon(t("suv.menu")); return; }
        const ctx = queryViewerCommand(first, (c) => c.getSuvContext());
        if (!ctx) { comingSoon(t("suv.menu")); return; }
        const mod = ctx.modality.toUpperCase();
        if (mod !== "PT" && mod !== "PET") { setToast(t("suv.petOnly")); return; }
        // 校正値の保存先は同じタイルのシリーズ（リサンプルと同じ作り。仮想タイルは保存しない）。
        const tile = patient.tiles.find((tl) => tl.id === first);
        const dims = tile ? tileDimsRef.current.get(tile.id) : undefined;
        const save = tile && !isVirtualTile(tile)
          ? { study: tile.study, series: tile.series, instances: tile.instances, mode, c: dims?.c ?? 0, t: dims?.t ?? 0 }
          : undefined;
        setSuvTarget({ imageId: ctx.imageId, seriesUid: ctx.seriesUid, save });
      },
      // Tag Viewer: 対象（選択→無ければ先頭）タイルのシリーズで既存の DICOM 属性ビューアを開く。
      openTagViewer: () => {
        const tid = resolveTargets()[0];
        if (!openTagsOf(tid)) comingSoon(t("main.toolbar.tagViewer"));
      },
      // Texture: 対象（選択→無ければ先頭）タイルのシリーズで Radiomics 可視化マップダイアログを開く。
      openTexture: () => {
        const tid = resolveTargets()[0];
        const tile = patient.tiles.find((tl) => tl.id === tid);
        if (!tile) { comingSoon(t("texture.menu")); return; }
        if (isVirtualTile(tile)) { notify(t(virtualDisabledKey(tile))); return; }
        setTextureTarget(tile);
      },
      // フィルタ画像（LoG）: 対象タイルのシリーズ全体に LoG を掛け、スケールごとに派生シリーズを作る。
      openFilterImage: () => {
        const tid = resolveTargets()[0];
        const tile = patient.tiles.find((tl) => tl.id === tid);
        if (!tile) { comingSoon(t("filterImg.menu")); return; }
        if (isVirtualTile(tile)) { notify(t(virtualDisabledKey(tile))); return; }
        setFilterImageTarget(tile);
      },
      // フィルタ層: 対象タイルに、LoG の派生シリーズを色分けで重ねる。
      openFilterLayers: () => {
        const tid = resolveTargets()[0];
        const tile = patient.tiles.find((tl) => tl.id === tid);
        if (!tile) { comingSoon(t("filterLayer.menu")); return; }
        if (isVirtualTile(tile)) { notify(t(virtualDisabledKey(tile))); return; }
        setFilterLayerTarget(tile);
      },
      // GLAM 解析: 別ウィンドウ（#glam）で開く。対象は localStorage 経由で渡す
      // （ウィンドウを跨ぐため。2D ビューアの graphy-viewer-ctx とは別キーにして取り合わない）。
      openGlamAnalysis: () => {
        const tid = resolveTargets()[0];
        const tile = patient.tiles.find((tl) => tl.id === tid);
        if (!tile) { comingSoon(t("glam.menu")); return; }
        if (isVirtualTile(tile)) { notify(t(virtualDisabledKey(tile))); return; }
        localStorage.setItem(GLAM_CTX_KEY, JSON.stringify({
          studyInstanceUid: tile.study.studyInstanceUid,
          seriesInstanceUid: tile.series.seriesInstanceUid,
        }));
        const d = desktop();
        if (d?.openViewer) void d.openViewer("glam");
        else window.open(`${window.location.pathname}#glam`, "graphy-glam");
      },
      // Radiomics 特徴量（ROI）: GLAM 解析と同じく別ウィンドウ。キーは別にして取り合わない。
      openRoiFeatures: () => {
        const tid = resolveTargets()[0];
        const tile = patient.tiles.find((tl) => tl.id === tid);
        if (!tile) { comingSoon(t("roiFeat.menu")); return; }
        if (isVirtualTile(tile)) { notify(t(virtualDisabledKey(tile))); return; }
        localStorage.setItem(ROI_FEATURE_CTX_KEY, JSON.stringify({
          studyInstanceUid: tile.study.studyInstanceUid,
          seriesInstanceUid: tile.series.seriesInstanceUid,
        }));
        const d = desktop();
        if (d?.openViewer) void d.openViewer("radiomics-features");
        else window.open(`${window.location.pathname}#radiomics-features`, "graphy-radiomics-features");
      },
      // IBSI 照合: ビューアの状態に依らない別ウィンドウ。
      openIbsiCheck: () => {
        const d = desktop();
        if (d?.openViewer) void d.openViewer("ibsi-check");
        else window.open(`${window.location.pathname}#ibsi-check`, "graphy-ibsi-check");
      },
      openMaxSection: () => {
        const tid = resolveTargets()[0];
        const tile = patient.tiles.find((tl) => tl.id === tid);
        if (!tile) { comingSoon(t("roiFeat.maxSection.menu")); return; }
        if (isVirtualTile(tile)) { notify(t(virtualDisabledKey(tile))); return; }
        setMaxSectionTarget(tile);
      },
      // レポート: 対象（選択→無ければ先頭）タイルのスタディでレポート編集ダイアログを開く。
      copyImage: () => {
        const tid = resolveTargets()[0];
        if (!tid) return;
        void copyTileImageAsking(tid, t);
      },
      // キー画像: 対象（選択→無ければ先頭）タイルの表示中の画像を、スタディの下書きレポートへ登録／解除する。
      // 宛先は ROI の貼り付けと同じ規則（選択が 1 つ／タイルが 1 つ／最後に触ったタイル）。`resolveTargets()[0]` だと、
      // 選択なしのとき全タイルの先頭＝常に 1 枚目のタイルに効いてしまい、2 枚目以降のシリーズに登録できない。
      print: () => {
        const job = preparePrint();
        if (job) setPrintJob(job);
        else notify(t("print.noTile"));
      },
      saveScreenCapture: () => {
        const r = prepareSaveSc();
        if (r.ok) setSaveSc({ tile: r.tile, ref: r.ref, snapshot: r.snapshot });
        else notify(t(r.key));
      },
      exportImage: () => { void openImageExport(); },
      exportMovie: () => openMovieExport(),
      toggleKeyImage: () => {
        const tid = resolveRoiEditTarget();
        const tile = patient.tiles.find((tl) => tl.id === tid);
        if (!tid || !tile) { notify(t("keyImage.pickTile")); return; }
        const ref = getSeriesCommands(tid)?.currentKeyRef() ?? null;
        if (!ref) { notify(t("keyImage.unavailable")); return; }
        void toggleKeyImage(tile.study, ref).then((r) => {
          // 登録・解除の通知は、どのシリーズのどの画像かを同じ形で示す。
          const at = (key: "added" | "removed", n: number) => {
            const series = tile.series.seriesDescription || `#${tile.series.seriesNumber ?? "?"}`;
            const number = ref.instanceNumber ?? "?";
            return ref.frame0 != null
              ? t(`keyImage.${key}AtFrame`, { series, number, frame: ref.frame0 + 1, n })
              : t(`keyImage.${key}At`, { series, number, n });
          };
          if (r.kind === "added") notify(at("added", r.count));
          else if (r.kind === "removed") notify(at("removed", r.count));
          else if (r.kind === "final-only") notify(t("keyImage.finalOnly"));
          else notify(t("keyImage.failed", { msg: r.message }));
        });
      },
      goKeyImage: (dir) => {
        const tid = resolveRoiEditTarget();
        const tile = tid ? tilesRef.current.find((tl) => tl.id === tid) : undefined;
        if (!tid || !tile) { notify(t("keyImage.pickTile")); return; }
        const r = getSeriesCommands(tid)?.goToKeyImage(dir);
        if (!r || r === "moved") return;
        if (r === "unavailable") { notify(t("keyImage.unavailable")); return; }
        void goKeySeries(tile, dir); // このシリーズに次（前）が無い（end）・キー画像が無い（none）→ 他のシリーズを探す
      },
      openReport: () => {
        const tid = resolveTargets()[0];
        const tile = patient.tiles.find((tl) => tl.id === tid);
        if (!tile) { comingSoon(t("main.toolbar.report")); return; }
        setReportTarget(tile);
      },
    }),
    [applyTool, resolveTargets, pluginTargets, resolveRoiEditTarget, notify, goKeySeries, onSetGrid, onSetSync, onSetFusion, onAddTransientTile, onRemoveTile, patient.patientKey, patient.tiles, comingSoon, t],
  );

  // AI アシスタント窓からの表示操作（main 中継）。許可リストの操作だけを受け、引数は実行器が再検証する。
  // 全患者モードのタイルに付ける患者の標識（色・頭文字・名前・ID）。
  const tagFor = (tile: Tile): PatientTag => {
    const pk = derivePatientKey(tile.study);
    const name = tile.study.patientName || "";
    const id = tile.study.patientId || "";
    return { name, id, initial: patientInitial(name, id), color: patientColorOf(colors, pk) };
  };
  const legendEntries = useMemo<LegendEntry[]>(() => {
    const m = new Map<string, LegendEntry>();
    for (const tl of patient.tiles) {
      const pk = derivePatientKey(tl.study);
      const e = m.get(pk);
      if (e) e.count++;
      else {
        const name = tl.study.patientName || "";
        const id = tl.study.patientId || "";
        m.set(pk, { key: pk, name, id, initial: patientInitial(name, id), color: patientColorOf(colors, pk), count: 1 });
      }
    }
    return [...m.values()];
  }, [patient.tiles, colors]);

  // 全患者モードで複数の患者を表示中は、ツールバーに「誰に効くか」を出す。
  const toolbarTargetLabel = (() => {
    if (!global || legendEntries.length <= 1) return undefined;
    const r = defaultTargets(
      patient.tiles.map((tl) => ({ id: tl.id, patientKey: derivePatientKey(tl.study) })),
      focusedTileId ?? getFocusedTile(),
      true,
    );
    if (r.ambiguous) return t("viewer2d.tb.targetNone");
    const first = patient.tiles.find((tl) => tl.id === r.ids[0]);
    const name = first ? first.study.patientName || first.study.patientId || "—" : "—";
    return t("viewer2d.tb.targetPatient", { name, n: r.ids.length });
  })();

  const wlPresets = useWlPresets();
  // W/L の一覧は、操作の対象のうち最後に触ったタイルに合わせる。
  const lastTouchedTile = useSyncExternalStore(subscribeFocusedTile, getFocusedTile);
  const wlRefTile = (() => {
    const pool = selectedIds.size > 0 ? patient.tiles.filter((tl) => selectedIds.has(tl.id)) : patient.tiles;
    const last = focusedTileId ?? lastTouchedTile;
    return pool.find((tl) => tl.id === last) ?? pool[0];
  })();
  const wlModality = wlRefTile ? wlRefTile.series.modality ?? "" : undefined;
  const wlWindows = useSyncExternalStore(subscribeTileWindows, () => getTileWindows(wlRefTile?.id));
  const wlContext = { modality: wlModality, windows: wlWindows };
  useAssistantBridge({
    tileIds: patient.tiles.map((tl) => tl.id),
    resolveTargets,
    openMaskReplace: (request) => new Promise((resolve) => setMcpReplace({ ...request, onResult: resolve })),
    openSaveSc: (request) => new Promise((resolve) => {
      const r = prepareSaveSc();
      if (!r.ok) { resolve({ ok: false, error: r.reason }); return; }
      setSaveSc({ tile: r.tile, ref: r.ref, snapshot: r.snapshot, request: { ...request, onResult: resolve } });
    }),
    openExportImage: (request: ExportImageRequest) => new Promise<ExportImageReply>((resolve) => { openImageExport(undefined, { ...request, onResult: resolve }).catch(() => resolve({ ok: false, error: "bad-result" })); }),
    isExportImageOpen: () => exportOpeningRef.current || !!document.querySelector('[data-testid="image-export-dialog"]'),
    activeTool,
    layoutCols: cols,
    layoutSetting: patient.gridCols, // 0 = 自動。元に戻すとき自動を固定の列数にしない
    setTool: applyTool, // アシスタント・外部クライアントの操作は、使用回数に数えない
    setLayoutCols: (c) => onSetGrid(patient.patientKey, 0, c),
    presets: wlPresetsForModality(wlPresets, wlModality)
      .filter(isSetPreset)
      .map((p) => ({ key: p.key, label: presetLabel(p, t), center: p.center, width: p.width, modality: p.modality })),
    captureTile: async (tileId, withRoi, crop) => {
      let rect = null;
      if (crop) {
        const groups = selectedRoiCanvasPoints(tileId);
        const bounds = roiBoundsFromCanvasPoints(groups);
        if (!bounds) return "no-selected-roi";
        const canvas = tileViewportElement(tileId)?.querySelector("canvas") as HTMLCanvasElement | null;
        if (!canvas || !canvas.clientWidth || !canvas.clientHeight) return null;
        rect = cropRect(bounds, canvas.clientWidth, canvas.clientHeight, canvas.width / canvas.clientWidth);
        if (!rect) return "roi-not-visible";
      }
      let url = await captureTileImage(tileId, withRoi);
      if (!url) return null;
      // 焼き込みマスクを塗るのは、切り出し・縮小の前（座標がずれないように）
      const tile = patient.tiles.find((tl) => tl.id === tileId);
      const burn = await paintBurnMask(tileId, url, tile?.series.seriesInstanceUid);
      url = burn.url;
      if (url && rect) url = await cropDataUrl(url, rect);
      const image = url ? await downscaleDataUrl(url, ASSISTANT_IMAGE_MAX_EDGE) : null;
      if (!image || !tile) return image;
      return {
        ...image,
        mask: burn.status,
        burnedIn: burn.burnedIn,
        burnedInUnknown: burn.burnedInUnknown,
        label: `${tile.series.modality ?? ""} #${tile.series.seriesNumber ?? "?"}`.trim(),
        source: {
          studyUid: tile.study.studyInstanceUid,
          seriesUid: tile.series.seriesInstanceUid,
          ...(burn.sop ? { sopUid: burn.sop } : {}),
          ...(burn.sopClass ? { sopClassUid: burn.sopClass } : {}),
          ...(burn.frame != null ? { frame: burn.frame + 1 } : {}),
        },
      };
    },
  });

  /**
   * ROI マネージャで行を選んだとき: **ハイライト＋その ROI が乗っているスライスへ移動**。
   *
   * <p>ハイライトは本体の注釈選択をそのまま使う（独自の強調を重ねない）。スライス移動は
   * `SeriesViewer` が持っているので `roiReveal` バス経由（`viewer/roiReveal.ts` の冒頭参照）。
   */
  const revealRoi = useCallback((roiUid: string) => {
    runViewerCommand(patient.tiles.map((tl) => tl.id), (c) => c.selectRoi(roiUid, true));
    pointHostRef.current?.announce(roiUid); // 点の ROI なら 3D の印も強調する
    const ann = annotationByUid(roiUid);
    const refId = ann?.metadata?.referencedImageId as string | undefined;
    if (!refId) return;
    // 🔴 `sopCommonModule` はその画像を読み込んだ後にしか答えないので、URL からの解決を含む
    //    `sopOfImageId` を使う（読んでいないスライスの ROI で 1 件も引けなくなる）。
    const sop = sopOfImageId(refId);
    if (!sop) return;
    emitRoiReveal({ sopInstanceUid: sop, frame: frameOfImageId(refId) });
  }, [patient.tiles]);

  // ツールの切り替えキー（W/P/Z/L/A/R/E）。ツールバー・メニューと同じ setTool を通す。
  // ROI のコピー / 貼り付け（Mod+C / Mod+V）。
  //
  // 🔴 **ここ（画面）に 1 本だけ置く。** Viewer2D 側に置くとタイルの数だけ window リスナが
  //    並び、貼り付けが全タイルで起きる。宛先は `resolveRoiEditTarget()` が 1 つに決める。
  const actionsRef = useRef(actions);
  actionsRef.current = actions;
  // タイル下の操作バーからのツール切替の依頼（ROI・描画ツール有効中のパンなど）を、画面のツールバーと同じ切替へ通す。
  // 依頼には画面の自動の切替（断面に入ったときなど）も含まれるので、使用回数に数えない。
  const applyToolRef = useRef(applyTool);
  applyToolRef.current = applyTool;
  useEffect(() => registerToolRequestHandler((name) => applyToolRef.current(name)), []);
  // グリッド表示だけの画面でも Delete が効くように（リスナは 1 本）。
  useEffect(() => installRoiDeleteKey(), []);
  // 戻る・進むボタンのクリックに割り当てた操作（設定。viewer/mouseBindings.ts）。ツールバーの同じ操作を呼ぶだけ。
  // 文字入力欄・解析ダイアログなどの上のクリックは、キー操作と同じく実行しない。
  useEffect(
    () =>
      registerMouseCommandHandler((cmd, target) => {
        if (isTextEntryTarget(target) || isInsideViewerOverlay(target)) return;
        runMouseCommand(cmd, actionsRef.current);
      }),
    [],
  );
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // 文字入力欄（ラベル編集など）と、器（解析ダイアログ）の中は触らない。
      // 🔴 INPUT を一律に除外しない —— スライススライダー（type="range"）も INPUT で、
      //    送った直後は focus が残る。実機で `Mod+V` が無反応になった（`isTextEntryTarget` 参照）。
      if (isTextEntryTarget(e.target)) return;
      if (isInsideViewerOverlay(e.target)) return;
      // 文字列を選択しているときの Mod+C は「文字のコピー」なので譲る。
      if (matchesShortcut("roi-copy", e)) {
        if ((window.getSelection()?.toString() ?? "") !== "") return;
        e.preventDefault();
        actionsRef.current.copyRoi();
      } else if (matchesShortcut("roi-paste", e)) {
        e.preventDefault();
        actionsRef.current.pasteRoi();
      } else if (brushActiveRef.current && (matchesShortcut("brush-smaller", e) || matchesShortcut("brush-larger", e))) {
        // ブラシ・消しゴムの使用中だけ、[ ] はキー画像ではなく直径。
        e.preventDefault();
        const bounds = actionsRef.current.getBrushBounds() ?? FALLBACK_BOUNDS;
        actionsRef.current.setBrushSize(stepDiameter(getBrushDiameter(), matchesShortcut("brush-larger", e) ? 1 : -1, bounds));
      } else if (matchesShortcut("keyimage-toggle", e)) {
        e.preventDefault();
        actionsRef.current.toggleKeyImage();
      } else if (matchesShortcut("keyimage-next", e)) {
        e.preventDefault();
        actionsRef.current.goKeyImage(1);
      } else if (matchesShortcut("keyimage-prev", e)) {
        e.preventDefault();
        actionsRef.current.goKeyImage(-1);
      } else if (matchesShortcut("roi-deselect", e)) {
        // preventDefault しない（同じ Esc でダイアログやメニューも閉じる）。
        deselectAllRois();
        clearCrossPoint(); // 3D ポイントも消す（点が無ければ何もしない）
      } else {
        const tool = TOOL_KEYS.find(([id]) => matchesShortcut(id, e));
        if (tool) {
          e.preventDefault();
          actionsRef.current.setTool(tool[1]);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // W/L プリセットの F キー。マウスの下のタイル（無ければ最後に触ったタイル）だけに当てる。
  // 戻り値: 割り当てがあった（ブラウザの既定動作を止める）か。
  const wlKeyRef = useRef<(fkey: WlFKey, pointed: string | null, repeat: boolean) => boolean>(() => false);
  wlKeyRef.current = (fkey, pointed, repeat) => {
    const id = pointed ?? focusedTileId ?? getFocusedTile();
    const tile = patient.tiles.find((tl) => tl.id === id) ?? (patient.tiles.length === 1 ? patient.tiles[0] : undefined);
    if (!tile) return false;
    const modality = normalizeModality(tile.series.modality);
    const r = resolveFKey(wlPresets, fkey, modality);
    const assigned = r.kind !== "none";
    if (repeat) return assigned;
    if (r.kind === "apply") runViewerCommand([tile.id], (c) => c.applyWlPreset(r.preset));
    else if (r.kind === "unset") emitToast(t("viewer2d.wl.key.unset", { name: presetLabel(r.preset, t), key: fkey }));
    else emitToast(t("viewer2d.wl.key.none", { key: fkey, modality: modality || "-" }));
    return assigned;
  };
  useEffect(() => {
    let pointer: { x: number; y: number } | null = null;
    const onMove = (e: MouseEvent) => { pointer = { x: e.clientX, y: e.clientY }; };
    const onOut = (e: MouseEvent) => { if (!e.relatedTarget) pointer = null; };
    const onKey = (e: KeyboardEvent) => {
      const fkey = parseFKey(e.key);
      if (!fkey || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      if (isTextEntryTarget(e.target) || isInsideViewerOverlay(e.target)) return;
      if (document.querySelector('[data-testid="wl-preset-dialog"]')) return;
      const under = pointer ? document.elementFromPoint?.(pointer.x, pointer.y)?.closest("[data-tile-id]") : null;
      // 割り当てがあるキーだけ、ブラウザの F5（再読み込み）などより W/L を優先する。
      if (wlKeyRef.current(fkey, under?.getAttribute("data-tile-id") ?? null, e.repeat)) e.preventDefault();
    };
    window.addEventListener("mousemove", onMove, true);
    window.addEventListener("mouseout", onOut, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousemove", onMove, true);
      window.removeEventListener("mouseout", onOut, true);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  return (
    <div style={tileArea}>
      {/*
        プラグインへ貸したシリーズビューパネル（H34）。**プロバイダの内側**に置くこと——
        ここがツリー上のどこにあるかで SeriesViewer が引ける context が決まる。
        描画先はポータルでプラグインの DOM へ飛ぶので、ここに場所は取らない。
      */}
      <PluginSeriesPanels />
      {/* 外部 AI 送信の同意ダイアログ。本体のツリー内に置かないと i18n が効かない。 */}
      <Viewer2DMenuBar
        onCustomizeToolbar={() => setToolbarCustomizeOpen(true)}
        onOpenAiSeg={desktop()?.computeConfirm ? openAiSegForTarget : undefined}
        actions={actions}
        refLines={refLines}
        panelVisible={panelVisible}
        scaleBarOn={scaleBarOn}
        activeTool={activeTool}
        wl={wlContext}
        gridRows={patient.gridRows}
        gridCols={patient.gridCols}
        isDemo={isDemo}
        hanging={{
          open: () => {
            if (hanging.blocked) { emitToast(t("viewer2d.hanging.multiPatient")); return; }
            // 対象（選択→無ければ先頭）タイルの検査に適用する。
            const target = resolveTargets()[0];
            const tile = patient.tiles.find((tl) => tl.id === target) ?? patient.tiles[0];
            if (tile) hanging.open(tile.study);
          },
          undo: hanging.undo,
          canUndo: hanging.canUndo,
          manage: hanging.manage,
          saveCurrent: () => {
            if (hanging.blocked) { emitToast(t("viewer2d.hanging.multiPatient")); return; }
            // 適用と同じく、対象（選択→無ければ先頭）タイルの検査について保存する。
            const target = resolveTargets()[0];
            const tile = patient.tiles.find((tl) => tl.id === target) ?? patient.tiles[0];
            if (tile) hanging.saveCurrent(tile.study, patient.tiles, { rows: patient.gridRows, cols: patient.gridCols });
          },
        }}
        onClose={() => window.close()}
      />
      <Viewer2DToolbar
        customizeOpen={toolbarCustomizeOpen}
        onCustomizeOpenChange={setToolbarCustomizeOpen}
        actions={actions}
        layoutCols={patient.gridCols}
        refLines={refLines}
        activeTool={activeTool}
        selectedCount={selectedIds.size}
        targetCount={n}
        targetLabel={toolbarTargetLabel}
        wl={wlContext}
      />
      {priorBar(() => actions.setTool(TOOL_IDS.crossPoint))}
      {lutOpen && (
        <LutDialog
          currentLutName={null}
          onSelect={(lut) => { runViewerCommand(resolveTargets(), (c) => c.applyLut(lut)); setLutOpen(false); }}
          onClose={() => setLutOpen(false)}
          advanced={{
            mode: "tone",
            applyOnOpen: false,
            canSeries: true,
            // 範囲とヒストグラムは、対象タイルの先頭（複数ならその 1 枚目）の表示中スライス／シリーズから読む。
            // 適用は対象タイル全部へ同じ絶対値の LUT・同じ範囲で送る。
            loadContext: (scope, onProgress) => {
              const ref = resolveTargets()[0];
              // ROI 内のヒストグラムも、全画素を読んだのと同じタイルから読む。
              lutRefTileRef.current = ref ?? null;
              if (!ref) return Promise.resolve(null);
              const ids =
                scope === "series"
                  ? (queryViewerCommand(ref, (c) => c.getStackImageIds()) ?? [])
                  : [queryViewerCommand(ref, (c) => c.getWindowState())?.imageId].filter((v): v is string => !!v);
              const base = queryViewerCommand(ref, (c) => c.getLutData());
              return ids.length ? loadLutContext(ids, onProgress).then((c) => (c ? { ...c, baseLut: base } : c)) : Promise.resolve(null);
            },
            onApplyUserLut: (lut, range) => runViewerCommand(resolveTargets(), (c) => c.applyUserLut(lut, range)),
            current: ((r) => (r ? (queryViewerCommand(r, (c) => c.getUserLut())?.lut ?? null) : null))(resolveTargets()[0]),
            roi: createLutRoiSource2d(() => {
              const ref = lutRefTileRef.current;
              return ref ? (queryViewerCommand(ref, (c) => c.getLutRoiContext()) ?? null) : null;
            }),
          }}
        />
      )}
      <WlPresetDialog open={presetsOpen} onClose={() => setPresetsOpen(false)} />
      {/* プラグインの派生シリーズ保存の確認（H4b・抑止不可）。 */}
      {transferDlg && (
        <RoiTransferDialog
          roiName={transferDlg.name}
          candidates={transferDlg.candidates}
          onClose={() => setTransferDlg(null)}
          onConfirm={(destId) => {
            const dlg = transferDlg;
            setTransferDlg(null);
            // ソースの ROI を患者座標のまま読み、宛先タイルで最も近いスライスへ置く。置けなければ何も作らず理由を出す。
            const entry = queryViewerCommand(dlg.src, (c) => c.getRoiWorldEntry(dlg.uid));
            if (!entry) { notify(t("roi.transfer.fail.read")); return; }
            const res = queryViewerCommand(destId, (c) => c.placeRoiByWorld(entry));
            if (!res) { notify(t("roi.transfer.fail.noTile")); return; }
            if (!res.ok) { notify(t(`roi.transfer.fail.${res.reason}`)); return; }
            notify(t("roi.transfer.done", { k: res.sliceIndex + 1, n: res.sliceCount, d: res.distMm.toFixed(2) }));
          }}
        />
      )}
      {mcpReplace && (
        <MaskReplaceDialog
          context={mcpReplace.context}
          rois={mcpReplace.rois}
          onClose={() => setMcpReplace(null)}
          request={mcpReplace}
        />
      )}
      {pluginSave && (
        <PluginSaveConfirmDialog
          request={pluginSave.request}
          onConfirm={() => pluginSave.onDecide(true)}
          onCancel={() => pluginSave.onDecide(false)}
        />
      )}
      {toast && (
        <div data-testid="viewer2d-toast" style={{
          position: "fixed", top: 56, left: "50%", transform: "translateX(-50%)", zIndex: 60,
          background: "rgba(33,40,48,0.92)", color: "#fff", padding: "6px 14px", borderRadius: 6,
          fontSize: 12, pointerEvents: "none", boxShadow: "0 4px 14px rgba(0,0,0,0.3)",
        }}>
          {toast}
        </div>
      )}
      <WandDialog />
      <ScissorsDialog />
      <ThresholdDialog />
      <LevelSetsDialog />
      {global && (
        <PatientLegend
          entries={legendEntries}
          targetKey={focusedPatientKey}
          onFlash={flashPatient}
          onRemove={onRemovePatient}
        />
      )}
      <div style={{ display: "flex", flex: 1, minHeight: 0 }}>
      {/* 単独表示のタイルは、このグリッドの外枠いっぱいに重ねる（他のタイルの大きさは変えない）。 */}
      <div style={{ position: "relative", flex: 1, minWidth: 0, minHeight: 0, display: "flex", flexDirection: "column" }}>
        <RoiSelectionBadge />
      <div
        data-testid="viewer2d-tile-grid"
        data-grid-rows={rows}
        data-grid-cols={cols}
        data-solo-tile={soloTileId ?? ""}
        style={{
          display: "grid",
          gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
          // 行数指定時は全ての行を可視領域の 1/rows にし、溢れた行はスクロールする。行自動なら最小 360px。
          // 行の高さに fr を使うと、溢れた行まで含めて可視領域を分け合い、画像の高さが無くなる。
          gridAutoRows: rows > 0 ? `calc((100% - ${8 * (rows - 1)}px) / ${rows})` : "minmax(360px, 1fr)",
          gap: 8,
          padding: 8,
          flex: 1,
          minHeight: 0,
          overflowY: "auto",
          // スクロールバーの出入りでセルの幅が約 15px 動かないよう、余白を常に確保する。
          scrollbarGutter: "stable",
        }}
      >
        {patient.tiles.flatMap((tile) => [
          <TileCell
            key={tile.id}
            tile={tile}
            priorRole={priorRoles.get(tile.id)}
            solo={soloTileId === tile.id}
            hiddenBySolo={soloTileId !== null && soloTileId !== tile.id}
            onToggleSolo={() => onToggleSolo(patient.patientKey, tile.id)}
            mode={mode}
            patientKey={derivePatientKey(tile.study)}
            patientTag={global ? tagFor(tile) : undefined}
            flash={flashKey !== null && flashKey === derivePatientKey(tile.study)}
            onFocusTile={() => setFocusedTileId(tile.id)}
            syncActive={tile.syncEnabled && (syncedByPatient.get(derivePatientKey(tile.study)) ?? 0) >= 2}
            syncEnabled={tile.syncEnabled}
            referenceLinesEnabled={refLines}
            showControls={panelVisible}
            scaleBar={scaleBarOn || patient.tiles.some((tl) => !!tl.transient?.scaleBar)}
            onFrameContextMenu={(e) => openFrameMenu(e, tile.id)}
            commandKey={tile.id}
            selected={selectedIds.has(tile.id)}
            onToggleSelect={() => toggleSelect(tile.id)}
            onRemove={() => onRemoveTile(patient.patientKey, tile.id)}
            onSyncToggle={() => onSetSync(patient.patientKey, tile.id, !tile.syncEnabled)}
            onFusionChange={(overlay) => onSetFusion(patient.patientKey, tile.id, overlay)}
            onRangeEdit={() => onTileRangeEdit(patient.patientKey, tile)}
            onRangeClear={() => onTileRangeClear(patient.patientKey, tile.id)}
            onDimChange={(c, tIdx, z) => tileDimsRef.current.set(tile.id, { c, t: tIdx, z })}
            onDrop={handleDrop}
            onExportImage={() => { setFocusedTileId(tile.id); void openImageExport(tile.id); }}
          />,
          // 単独表示のタイルは絶対配置でグリッドの流れから外れるので、同じ升に空の占位を置いて他のタイルが動かないようにする。
          soloTileId === tile.id ? <div key={`${tile.id}#solo-placeholder`} aria-hidden="true" /> : null,
        ])}
      </div>
      </div>
      {/* タイル枠の右クリックメニュー。View メニューと同じ panelVisible を操作するため表示は常に一致。 */}
      {frameMenu && (
        <div style={{ ...ctxMenuBox, left: frameMenu.x, top: frameMenu.y }} onClick={(e) => e.stopPropagation()}>
          <button
            style={ctxMenuItem}
            data-testid="frame-ctx-tags"
            onClick={() => { openTagsOf(frameMenu.tileId); setFrameMenu(null); }}
          >
            <span style={{ width: 14, display: "inline-block" }} />
            {t("viewer2d.ctx.showTags")}
          </button>
          <button
            style={ctxMenuItem}
            onClick={() => { setPanelVisible((v) => !v); setFrameMenu(null); }}
          >
            <span style={{ width: 14, display: "inline-block" }}>{panelVisible ? "✓" : ""}</span>
            {t("viewer2d.toolPanel.label")}
          </button>
        </div>
      )}
      {/* ROI の上での右クリック: 複製・コピーと、（ポリゴン系なら）スプライン Fit。 */}
      {roiMenu && (
        <div style={{ ...ctxMenuBox, left: roiMenu.x, top: roiMenu.y }} onClick={(e) => e.stopPropagation()}>
          {roiMenu.freeLine &&
            (["redraw", "move"] as const).map((mode) => (
              <button
                key={mode}
                style={ctxMenuItem}
                data-testid={`roi-ctx-freeline-${mode}`}
                onClick={() => {
                  setFreeLineDragMode(mode);
                  emitToast(t(mode === "move" ? "roi.freeLine.mode.move" : "roi.freeLine.mode.redraw"));
                  setRoiMenu(null);
                }}
              >
                <span style={{ width: 14, display: "inline-block" }}>{getFreeLineDragMode() === mode ? "✓" : ""}</span>
                {t(mode === "move" ? "roi.freeLine.drag.move" : "roi.freeLine.drag.redraw")}
              </button>
            ))}
          <button
            style={ctxMenuItem}
            data-testid="roi-ctx-duplicate"
            onClick={() => {
              actions.duplicateRoi(roiMenu.uid);
              setRoiMenu(null);
            }}
          >
            <span style={{ width: 14, display: "inline-block" }} />
            {t("viewer2d.roi.duplicate")}
          </button>
          <button
            style={ctxMenuItem}
            data-testid="roi-ctx-copy"
            onClick={() => {
              actions.copyRoi(roiMenu.uid);
              setRoiMenu(null);
            }}
          >
            <span style={{ width: 14, display: "inline-block" }} />
            {t("viewer2d.roi.copy")}
          </button>
          <button
            style={ctxMenuItem}
            data-testid="roi-ctx-transfer"
            onClick={() => {
              actions.transferRoi(roiMenu.uid);
              setRoiMenu(null);
            }}
          >
            <span style={{ width: 14, display: "inline-block" }} />
            {t("viewer2d.roi.transfer")}
          </button>
          {roiMenu.measure && (
            <button
              style={roiMenu.convertible ? ctxMenuItem : { ...ctxMenuItem, opacity: 0.4, cursor: "not-allowed" }}
              data-testid="roi-ctx-to-roi"
              disabled={!roiMenu.convertible}
              title={roiMenu.convertible ? undefined : t("roi.toRoi.unsupported")}
              onClick={() => {
                actions.convertMeasureToRoi(roiMenu.uid);
                setRoiMenu(null);
              }}
            >
              <span style={{ width: 14, display: "inline-block" }} />
              {t("viewer2d.roi.toRoi")}
            </button>
          )}
          {!roiMenu.measure && (
            <button
              style={ctxMenuItem}
              data-testid="roi-ctx-interpolate"
              onClick={() => {
                actions.interpolateRois();
                setRoiMenu(null);
              }}
            >
              <span style={{ width: 14, display: "inline-block" }} />
              {t("viewer2d.roi.interpolate")}
            </button>
          )}
          {roiMenu.splineable && (
            <button
              style={ctxMenuItem}
              data-testid="roi-ctx-spline-fit"
              onClick={() => {
                const ann = annotationByUid(roiMenu.uid);
                if (ann && isRoiLocked(roiMenu.uid)) notify(t("viewer2d.roi.lockedNoChange"));
                else if (ann && setSplineFitOn(ann, !roiMenu.fitted)) renderAnnotations();
                setRoiMenu(null);
              }}
            >
              <span style={{ width: 14, display: "inline-block" }}>{roiMenu.fitted ? "✓" : ""}</span>
              {t("viewer2d.roi.splineFit.menu")}
            </button>
          )}
          {roiMenu.editable && (
            <>
              <button
                style={ctxMenuItem}
                data-testid="roi-ctx-add-point"
                onClick={() => {
                  const ann = annotationByUid(roiMenu.uid);
                  const host = roiMenuHostRef.current;
                  const r = ann && host ? addPolygonPoint(ann, host, roiMenu.x, roiMenu.y) : "unsupported";
                  if (r !== "ok") notify(t(r === "far" ? "viewer2d.roi.addPoint.far" : "viewer2d.roi.points.unsupported"));
                  setRoiMenu(null);
                }}
              >
                <span style={{ width: 14, display: "inline-block" }} />
                {t("viewer2d.roi.addPoint")}
              </button>
              <button
                style={roiMenu.atPoint ? ctxMenuItem : { ...ctxMenuItem, opacity: 0.4, cursor: "not-allowed" }}
                data-testid="roi-ctx-remove-point"
                disabled={!roiMenu.atPoint}
                title={roiMenu.atPoint ? undefined : t("viewer2d.roi.removePoint.noHandle")}
                onClick={() => {
                  const ann = annotationByUid(roiMenu.uid);
                  const host = roiMenuHostRef.current;
                  const r = ann && host ? removePolygonPoint(ann, host, roiMenu.x, roiMenu.y) : "unsupported";
                  if (r === "min") notify(t("viewer2d.roi.removePoint.min"));
                  else if (r !== "ok") notify(t("viewer2d.roi.removePoint.noHandle"));
                  setRoiMenu(null);
                }}
              >
                <span style={{ width: 14, display: "inline-block" }} />
                {t("viewer2d.roi.removePoint")}
              </button>
            </>
          )}
          {roiMenu.openLine && (
            <button
              style={ctxMenuItem}
              data-testid="roi-ctx-continue"
              onClick={() => {
                const ann = annotationByUid(roiMenu.uid);
                const host = roiMenuHostRef.current;
                if (!(ann && host && continuePolyline(ann, host))) notify(t("viewer2d.roi.continue.failed"));
                else notify(t("viewer2d.roi.continue.started"));
                setRoiMenu(null);
              }}
            >
              <span style={{ width: 14, display: "inline-block" }} />
              {t("viewer2d.roi.continue")}
            </button>
          )}
          {roiMenu.openLine && (
            <button
              style={roiMenu.joinable ? ctxMenuItem : { ...ctxMenuItem, opacity: 0.4, cursor: "not-allowed" }}
              data-testid="roi-ctx-join"
              disabled={!roiMenu.joinable}
              title={roiMenu.joinable ? undefined : t("viewer2d.roi.join.hint")}
              onClick={() => {
                actions.joinPolylines();
                setRoiMenu(null);
              }}
            >
              <span style={{ width: 14, display: "inline-block" }} />
              {t("viewer2d.roi.join")}
            </button>
          )}
        </div>
      )}
      {showRoiMgr && (
        <RoiManagerPanel
          shownSeries={shownRoiSeries}
          activePatientKey={
            global ? (focusedPatientKey ?? (patient.tiles[0] ? derivePatientKey(patient.tiles[0].study) : "")) : patient.patientKey
          }
          isDemo={isDemo}
          mode={mode}
          onRevealRoi={revealRoi}
          onDuplicateRoi={(uid) => actions.duplicateRoi(uid)}
          onTransferRoi={(uid) => actions.transferRoi(uid)}
          onMaskToContour={maskToContour}
          onMaskReplaceContext={maskReplaceContext}
          onCopyRoi={(uid) => actions.copyRoi(uid)}
          onConvertToRoi={(uid) => actions.convertMeasureToRoi(uid)}
          onClose={() => setShowRoiMgr(false)}
        />
      )}
      {fourier && (
        <FourierDialog
          key={fourier.tileId}
          seriesLabel={fourier.label}
          loadPixels={() => actions.getPixelData(fourier.tileId)}
          onClose={() => setFourier(null)}
        />
      )}
      {valueInsp && (
        <ValueInspectorDialog
          key={valueInsp.tile.id}
          study={valueInsp.tile.study}
          series={valueInsp.tile.series}
          instances={valueInsp.tile.instances}
          mode={mode}
          getProbes={() => queryViewerCommand(valueInsp.tile.id, (c) => c.getRois()) ?? []}
          onClose={() => setValueInsp(null)}
        />
      )}
      {histo && (
        <HistogramDialog
          key={histo.tile.id}
          study={histo.tile.study}
          series={histo.tile.series}
          instances={histo.tile.instances}
          mode={mode}
          initialZ={histo.z}
          initialC={histo.c}
          initialT={histo.t}
          onClose={() => setHisto(null)}
        />
      )}
      {resample && (
        <ResampleDialog
          key={resample.tile.id}
          study={resample.tile.study}
          series={resample.tile.series}
          instances={resample.tile.instances}
          mode={mode}
          c={resample.c}
          t={resample.t}
          roiCenter={resample.roiCenter}
          onClose={() => setResample(null)}
        />
      )}
      {stitchOpen && (
        <StitchDialog
          patientId={patient.patientId}
          mode={mode}
          candidates={patient.tiles.filter((tl) => !isVirtualTile(tl)).map((tl) => {
            const d = tileDimsRef.current.get(tl.id);
            return { id: tl.id, study: tl.study, series: tl.series, instances: tl.instances, c: d?.c ?? 0, t: d?.t ?? 0 };
          })}
          onClose={() => setStitchOpen(false)}
        />
      )}
      {suvTarget && (
        <SUVCalibrationDialog
          key={suvTarget.seriesUid}
          imageId={suvTarget.imageId}
          seriesUid={suvTarget.seriesUid}
          applied={getSuv(suvTarget.seriesUid)}
          saveCtx={suvTarget.save}
          onClose={() => setSuvTarget(null)}
        />
      )}
      {tagTarget && (
        <TagViewerDialog
          key={tagTarget.tile.id}
          open
          study={tagTarget.tile.study}
          series={tagTarget.tile.series}
          sopInstanceUid={tagTarget.sop}
          tree={patient.tiles.filter((tl) => !tl.transient).map((tl) => ({ study: tl.study, series: tl.series, instances: tl.instances }))}
          editable={mode === "standalone"}
          onClose={() => setTagTarget(null)}
        />
      )}
      {maxSectionTarget && (
        <MaxSectionDialog
          studyUid={maxSectionTarget.study.studyInstanceUid}
          seriesUid={maxSectionTarget.series.seriesInstanceUid}
          onClose={() => setMaxSectionTarget(null)}
        />
      )}
      {printJob && (
        <PrintDialog
          job={printJob}
          keySource={printJob.keyStudy ? {
            patient: printJob.keyStudy.patient,
            load: () => loadPrintKeyImages(printJob.keyStudy!.studyInstanceUid),
            render: (item) => renderKeyImage(mode, printJob.keyStudy!.studyInstanceUid, item),
          } : null}
          host={desktop()?.printRender && desktop()?.saveFile ? { renderPrint: desktop()!.printRender!, saveFile: desktop()!.saveFile! } : null}
          onSaved={() => { setPrintJob(null); emitToast(t("print.done")); }}
          onPrinted={() => { setPrintJob(null); emitToast(t("print.sent")); }}
          onClose={() => setPrintJob(null)}
        />
      )}
      {imageExport && (
        <ImageExportDialog
          snapshot={imageExport.snapshot}
          meta={imageExport.meta}
          blocks={imageExport.blocks}
          tone={queryViewerCommand(imageExport.tileId, (c) => c.getToneRender())?.kind ?? null}
          cropRect={imageExport.cropRect}
          initial={imageExport.initial}
          request={imageExport.request}
          aiStamp={isAiStampedTile(tileViewportElement(imageExport.tileId))}
          readSource={() => readExportSource(imageExport.tileId, imageExport.modality)}
          save={saveExportedImage}
          readDicom={imageExport.dicomRef ? (display) => readExportDicom(imageExport, display) : undefined}
          series={imageExport.series}
          sink={desktop()?.exportFolderBegin ? "folder" : "zip"}
          saveSeries={(sel, ctl) => saveExportedSeries(imageExport, sel, ctl)}
          onChoice={(sel) => { void saveSettings({ [IMAGE_EXPORT_KEY]: serializeLastSelection(sel) }).catch(() => undefined); }}
          onSaved={(info) => {
            setImageExport(null);
            emitToast(info ? t(info.location ? "imgExport.series.doneAt" : "imgExport.series.done", { n: info.count, path: info.location ?? "" }) : t("imgExport.done"));
          }}
          onClose={() => setImageExport(null)}
        />
      )}
      {movieExport && (
        <MovieExportDialog
          count={movieExport.source.ids.length}
          excluded={movieExport.source.excluded}
          phase={movieExport.source.phase ? { count: movieExport.source.phase.ids.length, excluded: movieExport.source.phase.excluded, labels: movieExport.source.phase.labels, blocked: movieExport.source.phase.blocked } : null}
          defaultFps={movieExport.source.fps}
          block={movieExport.block}
          fileName={(d) => movieFileName(movieExport.meta, "mp4", d)}
          renderPreview={(o) => renderMoviePreview(movieExport, o)}
          run={(o, ctl) => runMovieExport(movieExport, o, ctl)}
          saveZip={(zip, d) => saveMovieBytes(zip, movieFileName(movieExport.meta, "zip", d), "zip")}
          onClose={() => setMovieExport(null)}
        />
      )}
      {saveSc && (
        <SaveScDialog
          snapshot={saveSc.snapshot}
          request={saveSc.request}
          destination={screenCaptureDestination}
          save={(png, description, extra) => postScreenCapture(screenCaptureMeta({
            studyInstanceUid: saveSc.tile.study.studyInstanceUid,
            seriesInstanceUid: saveSc.tile.series.seriesInstanceUid,
            description,
            ref: saveSc.ref,
            instances: saveSc.tile.instances,
            ...extra,
          }), png)}
          onSaved={(result) => {
            emitDbChanged({ reason: "series-create", studyUids: [saveSc.tile.study.studyInstanceUid] });
            setSaveSc(null);
            emitToast(t("saveSc.done", { n: result.seriesNumber }));
          }}
          onClose={() => setSaveSc(null)}
        />
      )}
      {reportTarget && (
        <ReportEditorDialog
          key={reportTarget.id}
          open
          study={reportTarget.study}
          series={reportTarget.series}
          mode={mode}
          onClose={() => setReportTarget(null)}
        />
      )}
      {textureTarget && (
        <TextureDialog
          key={textureTarget.id}
          study={textureTarget.study}
          series={textureTarget.series}
          onCreated={(seriesUid) => {
            // 生成された可視化マップシリーズを取得し、対象タイルの隣に新規タイルとして表示。
            const study = textureTarget.study;
            const tid = textureTarget.id;
            void fetchSeries(study.studyInstanceUid)
              .then((list) => {
                const created = list.find((s) => s.seriesInstanceUid === seriesUid);
                if (created) onInsertAdjacent(patient.patientKey, tid, false, study, created);
                else setToast(t("texture.saved"));
              })
              .catch(() => setToast(t("texture.saved")));
          }}
          onClose={() => setTextureTarget(null)}
        />
      )}
      {filterLayerTarget && (
        <FilterLayerDialog
          key={filterLayerTarget.id}
          tileId={filterLayerTarget.id}
          study={filterLayerTarget.study}
          series={filterLayerTarget.series}
          onClose={() => setFilterLayerTarget(null)}
        />
      )}
      {filterImageTarget && (
        <FilterImageDialog
          key={filterImageTarget.id}
          study={filterImageTarget.study}
          series={filterImageTarget.series}
          onCreated={(seriesUids) => {
            // 作れたフィルタ画像のうち 1 本目を、対象タイルの隣に新しいタイルで開く（残りは一覧から開ける）。
            const study = filterImageTarget.study;
            const tid = filterImageTarget.id;
            setToast(t("filterImg.saved", { n: seriesUids.length }));
            void fetchSeries(study.studyInstanceUid)
              .then((list) => {
                const first = list.find((s) => s.seriesInstanceUid === seriesUids[0]);
                if (first) onInsertAdjacent(patient.patientKey, tid, false, study, first);
              })
              .catch(() => {});
          }}
          onClose={() => setFilterImageTarget(null)}
        />
      )}
      {wlAdjust && (
        <WwWlAdjustDialog
          key={wlAdjust.tileIds.join(",") + wlAdjust.imageId}
          target={wlAdjust}
          onApply={(center, width) =>
            runViewerCommand(wlAdjust.tileIds, (c) => c.setWindowLevel(center, width))
          }
          onReset={() => {
            runViewerCommand(wlAdjust.tileIds, (c) => c.resetWindow());
            return queryViewerCommand(wlAdjust.tileIds[0], (c) => {
              const s = c.getWindowState();
              return s ? { center: s.center, width: s.width } : null;
            });
          }}
          readTone={() => queryViewerCommand(wlAdjust.tileIds[0], (c) => c.getToneState())}
          onTone={(choice) => {
            runViewerCommand(wlAdjust.tileIds, (c) => c.setToneChoice(choice));
            return queryViewerCommand(wlAdjust.tileIds[0], (c) => {
              const s = c.getWindowState();
              return s ? { center: s.center, width: s.width } : null;
            });
          }}
          onClose={() => setWlAdjust(null)}
          onRangePick={(done) => {
            const ids = wlAdjust.tileIds;
            const stop = () => runViewerCommand(ids, (c) => c.setRangePick(null));
            runViewerCommand(ids, (c) => c.setRangePick((result) => { stop(); done(result); }));
            return stop;
          }}
        />
      )}
      </div>
    </div>
  );
}

// ── TileCell ──────────────────────────────────────────────────

function TileCell({
  tile,
  priorRole,
  solo,
  hiddenBySolo,
  onToggleSolo,
  mode,
  patientKey,
  patientTag,
  flash,
  onFocusTile,
  syncActive,
  syncEnabled,
  referenceLinesEnabled,
  showControls,
  scaleBar,
  onFrameContextMenu,
  commandKey,
  selected,
  onToggleSelect,
  onRemove,
  onSyncToggle,
  onFusionChange,
  onRangeEdit,
  onRangeClear,
  onDimChange,
  onDrop,
  onExportImage,
}: {
  tile: Tile;
  /** 前回検査との比較中の役割。見出しに「今回」「前回」を付ける。 */
  priorRole?: "current" | "prior";
  /** ヘッダのダブルクリックで単独表示中（グリッドの外枠いっぱいに重ねる）。 */
  solo: boolean;
  /** 別のタイルが単独表示中（大きさは保ったまま見えなくする。viewport を作り直さず、戻したとき同じ状態にする）。 */
  hiddenBySolo: boolean;
  onToggleSolo: () => void;
  mode: "standalone" | "web";
  patientKey: string;
  /** 全患者モードのときだけ。患者の色枠・ヘッダの患者表示に使う（取り違え防止）。 */
  patientTag?: PatientTag;
  /** 凡例のチップを押した患者のタイルを短く強調する。 */
  flash?: boolean;
  /** このタイルを触った（操作の対象の患者を決める）。 */
  onFocusTile?: () => void;
  syncActive: boolean;
  syncEnabled: boolean;
  referenceLinesEnabled: boolean;
  /** 画像下のツールパネルを表示するか。全タイルで false にすると同一サイズの画像パネルで比較できる。 */
  showControls: boolean;
  /** 値スケールバーの固定幅列を出すか（全体設定 OR プラグインの一時タイルの指定）。 */
  scaleBar: boolean;
  /** タイル枠の右クリック（画像キャンバス上は除外）。ツールパネル切替メニューを開く。 */
  onFrameContextMenu: (e: React.MouseEvent) => void;
  commandKey: string;
  selected: boolean;
  onToggleSelect: () => void;
  onRemove: () => void;
  onSyncToggle: () => void;
  onFusionChange: (overlay: FusionOverlay | undefined) => void;
  onRangeEdit: () => void;
  onRangeClear: () => void;
  onDimChange: (c: number, t: number, z: number) => void;
  onDrop: (targetTileId: string, zone: "before" | "after" | "center" | "none") => void;
  /** ⤓ のクリック: 画像の書き出し窓を開く。 */
  onExportImage: () => void;
}) {
  const { t } = useI18n();
  useDateFormat(); // 書式の設定が変わったら再描画する
  // 動画タイル（表示の操作だけを受けるタイル）。同期（🔗）の対象外
  const isVideoTile = useIsDisplayOnlyTile(commandKey);
  // ドラッグオーバー中のゾーン（ビジュアルオーバーレイ制御用）
  // タイル単位のツールパネル開閉。画面全体の panelVisible（View メニュー・右クリックの一括切替）が変わったら
  // それで上書きし、タイルの開閉ボタンで個別にも切り替える。Fusion バーも同じ開閉に束ねる。
  const [panelOpen, setPanelOpen] = useState(showControls);
  useEffect(() => { setPanelOpen(showControls); }, [showControls]);
  const [dropZone, setDropZone] = useState<"before" | "after" | "center" | "none" | null>(null);

  // Fusion: オーバーレイの C/T インデックス（ユーザーが任意に選択）
  const [fusionC, setFusionC] = useState(0);
  const [fusionT, setFusionT] = useState(0);
  // Fusion: オーバーレイのレイアウト（nC/nT の C/T スライダー制御用）
  const [fusionLayout, setFusionLayout] = useState<SeriesLayout>(() => buildSeriesLayout([]));
  // Fusion: オーバーレイの LUT（null でグレースケール）
  const [fusionLut, setFusionLut] = useState<LutData | null>(null);
  // Fusion: オーバーレイ W/L の上書き（null で DICOM 既定/自動）と、その既定値（入力の初期表示用）。
  const [fusionWL, setFusionWL] = useState<{ center: number; width: number } | null>(null);
  const [fusionAutoWL, setFusionAutoWL] = useState<{ center: number; width: number } | null>(null);
  // Fusion: 前景に当たっている階調（札。線形は null）。
  const [fusionTone, setFusionTone] = useState<"sigmoid" | "voilut" | null>(null);
  // Fusion: 等値線（前景の表示単位の値 1 本）。保存しないタイルの UI 状態（前景 W/L と同じ扱い）。
  const [isolineOn, setIsolineOn] = useState(false);
  const [isolineLevel, setIsolineLevel] = useState<number | null>(null);
  // Fusion: 手動位置合わせ（`fw/registration-design.md` R1）。moving をどう動かすかの 6 パラメータ。
  // 座標・回転中心は持たない（幾何は FusionImageViewer 側で前景ボリュームから算出する）。
  const [fusionAdjust, setFusionAdjust] = useState<ManualAdjust>(ZERO_ADJUST);
  // 空間 Fusion（IOP/IPP あり）で描けているか。false のとき手動位置合わせは効かない。
  const [fusionSpatial, setFusionSpatial] = useState(true);
  // 自動位置合わせ（R3）の結果。**手動の 6 値とは別に持つ**（設計 §12.1）。
  // プレビューは composeTransforms(自動, 手動) で合成される。
  const [fusionRegistration, setFusionRegistration] = useState<RegistrationResult | null>(null);
  const [registrationOpen, setRegistrationOpen] = useState(false);
  // Fusion の演算結果を新規シリーズとして保存するダイアログ。背景（このタイル）の現在の C/T は onDimChange で控える。
  const [fusionCalcOpen, setFusionCalcOpen] = useState(false);
  const bgDimsRef = useRef({ c: 0, t: 0 });
  /**
   * 記録の復元状態。
   *
   * <p>`stale` は「記録はあるが入力が変わっている」。**この場合は黙って適用しない** —
   * 同じ SeriesInstanceUID でも中身が入れ替わっていることがあり、当てると
   * もっともらしいが間違った重ね合わせになる。画面上は完成して見えるので最も危ない。
   */
  const [restoreState, setRestoreState] = useState<
    { kind: "none" } | { kind: "restored"; savedAt: string; accepted?: AcceptedDespiteMismatch }
    | { kind: "stale"; record: RegistrationRecord; changed: ("fixed" | "moving")[] }
  >({ kind: "none" });
  /** 保存に使う版（読まずに上書きしないため）。 */
  const docVersionRef = useRef<number | null>(null);
  const refsRef = useRef<{ fixed: SeriesRef; moving: SeriesRef } | null>(null);
  /**
   * 「指紋不一致のまま承認した」印。**以後の保存すべてに引き継ぐ**。
   *
   * <p>引き継がないと、承認したあと手動調整を少し動かしただけで印が消え、記録は
   * 「最初から合っていた」顔をしてしまう。変換そのものは依然として**別の入力に対して
   * 計算されたもの**なので、その事実は変換が入れ替わるまで残さなければならない。
   */
  const acceptedRef = useRef<AcceptedDespiteMismatch | null>(null);
  /**
   * いま表示している自動結果が**復元されたもの**なら、その保存日時。
   *
   * <p>`restoreState` では代用できない。保存に成功したときも `restored` になるため、
   * 計算したばかりの結果まで「復元」と表示されてしまう。
   */
  const [restoredResultAt, setRestoredResultAt] = useState<string | null>(null);
  // 差分・乗算の間は、ROI 計測が背景画像を読んでいることを計測側へ伝える（fusionMeasureContext.ts）
  const fusionBlendNow = tile.fusion?.blend;
  const fusionFgLabel = tile.fusion
    ? tile.fusion.series.seriesDescription || `#${tile.fusion.series.seriesNumber ?? "?"} ${tile.fusion.series.modality ?? ""}`.trim()
    : "";
  useEffect(() => {
    if (!tile.fusion || !isFusionCalcBlend(fusionBlendNow)) return;
    setFusionMeasure(tile.id, {
      backgroundSeriesUid: tile.series.seriesInstanceUid,
      foregroundLabel: fusionFgLabel,
      blend: fusionBlendNow,
    });
    return () => setFusionMeasure(tile.id, null);
  }, [tile.id, tile.fusion, tile.series.seriesInstanceUid, fusionBlendNow, fusionFgLabel]);

  // fusion が切り替わったら C/T / LUT / W/L / 位置合わせをリセット
  const prevFusionSeriesUid = useRef<string | null>(null);
  useEffect(() => {
    const uid = tile.fusion?.series.seriesInstanceUid ?? null;
    if (uid !== prevFusionSeriesUid.current) {
      prevFusionSeriesUid.current = uid;
      // ドロップ元タイルで表示中だった C/T を初期値に（無ければ 0）。
      setFusionC(tile.fusion?.initialC ?? 0);
      setFusionT(tile.fusion?.initialT ?? 0);
      // ドロップ元タイルの LUT を引き継ぐ（無ければグレースケール）。
      setFusionLut(tile.fusion?.initialLut ?? null);
      setFusionWL(null);
      setFusionAutoWL(null);
      setIsolineOn(false);
      setIsolineLevel(null);
      fusionAutoWLSeeded.current = false;
      // 別シリーズの調整量を引きずらない（前のシリーズ向けのズレが黙って適用される事故を防ぐ）。
      // 自動位置合わせの結果も同じ理由で必ず捨てる — こちらは「前のシリーズに対して
      // 数十秒かけて求めた変換」なので、黙って残ると手動よりも気付きにくい。
      setFusionAdjust(ZERO_ADJUST);
      setFusionRegistration(null);
      setRegistrationOpen(false);
      setFusionSpatial(true);
      setRestoreState({ kind: "none" });
      refsRef.current = null;
      acceptedRef.current = null;
      setRestoredResultAt(null);
    }
  }, [tile.fusion?.series.seriesInstanceUid]);

  const seriesLabel = tile.concat
    ? tile.concat.axis === "t"
      ? t("series.concat.timeHeading", { parts: tile.concat.labels.join(" → "), phases: tile.concat.layout.nT })
      : t("series.concat.heading", { parts: tile.concat.labels.join(" + "), count: tile.concat.layout.nZ })
    : tile.series.seriesDescription ||
      `#${tile.series.seriesNumber ?? "?"} ${tile.series.modality ?? ""}`.trim();
  const dateFmt = useDateFormat(); // 書式が変わったら見出しを描き直す
  const dateLabel = tile.study.studyDate ? formatDicomDate(tile.study.studyDate, dateFmt.date) : "";
  const studyDesc = tile.study.studyDescription || "";

  // 既定 W/L の受け取り。**useCallback で識別子を固定する**。
  // renderFusionOverlay の戻り値（レンダプロップ）の内側で作ると `renderOverlay(ctx)` が
  // 呼ばれるたびに別関数になり、FusionImageViewer 側の再計算が毎レンダ走る。
  //
  // ★ 通知は **シリーズごとに 1 回だけ**にする。
  //
  // 自動 W/L はスライスごとに違う値になるので、毎回通知すると **スライス送りのたびに
  // 親が再レンダ**し、さらに FusionControlBar の W/L 入力同期 effect が走る。
  // 連続してスライスを送ると更新が積み上がり、React の入れ子更新の上限に達して
  // `Maximum update depth exceeded` になる（実際にこれが原因の 1 つだった）。
  // このコールバックの用途はコメントのとおり**コントロールバーの初期値シード**なので、
  // 毎スライス更新する必要はない。「Auto」を押したときは種を蒔き直す。
  const fusionAutoWLSeeded = useRef(false);
  const handleFusionAutoWL = useCallback((center: number, width: number) => {
    if (fusionAutoWLSeeded.current) return;
    fusionAutoWLSeeded.current = true;
    setFusionAutoWL({ center, width });
  }, []);

  // Fusion オーバーレイ描画。base 画像の表示矩形(rect)・現在スライス(imageId/index)に重ねる。
  // useMemo で安定化（毎レンダ別関数だと Viewer2D 側の rect 初期計算 effect がループするため）。
  /**
   * Fusion の組み合わせが決まったら、保存済みの位置合わせを探して復元する。
   *
   * <p>**開き直しても同じ重ね合わせになる**ことが、この機能が使い物になる条件。
   * エンジンは決定的だが、それはコードが同一である限りの話なので、
   * 再現は「保存した変換を読み戻す」ことで担保する（再計算に依存させない）。
   */
  useEffect(() => {
    const fusion = tile.fusion;
    if (!fusion) return;
    let cancelled = false;
    (async () => {
      try {
        const [fixedLayout, movingLayout] = await Promise.all([
          fetchSeriesLayout(tile.study.studyInstanceUid, tile.series.seriesInstanceUid),
          fetchSeriesLayout(fusion.study.studyInstanceUid, fusion.series.seriesInstanceUid),
        ]);
        if (cancelled) return;
        const refs = {
          fixed: {
            studyInstanceUid: tile.study.studyInstanceUid,
            seriesInstanceUid: tile.series.seriesInstanceUid,
            c: 0, t: 0,
            fingerprint: fingerprintFromLayout(tile.series.seriesInstanceUid, fixedLayout),
          },
          moving: {
            studyInstanceUid: fusion.study.studyInstanceUid,
            seriesInstanceUid: fusion.series.seriesInstanceUid,
            c: fusion.initialC ?? 0, t: fusion.initialT ?? 0,
            fingerprint: fingerprintFromLayout(fusion.series.seriesInstanceUid, movingLayout),
          },
        };
        refsRef.current = refs;

        const { doc, version } = await loadRegistrations(patientKey);
        if (cancelled) return;
        docVersionRef.current = version;
        const found = findRecord(doc, refs.fixed, refs.moving);
        if (found.status === "ok") {
          setFusionRegistration(found.record.registration);
          setFusionAdjust(found.record.adjust);
          // 過去に承認された記録なら、その事実も一緒に戻す。ここで捨てると、
          // 次の保存で印が消えて「合っていた記録」に化ける。
          acceptedRef.current = found.record.acceptedDespiteMismatch ?? null;
          setRestoredResultAt(found.record.registration ? found.record.savedAt : null);
          setRestoreState({
            kind: "restored",
            savedAt: found.record.savedAt,
            accepted: found.record.acceptedDespiteMismatch,
          });
        } else if (found.status === "stale") {
          // ★ 当てない。理由を出して、利用者に判断させる。
          setRestoreState({ kind: "stale", record: found.record, changed: found.changed });
        }
      } catch {
        // 復元できないことで Fusion 自体が使えなくなるのは筋が悪い。黙って続行する。
      }
    })();
    return () => { cancelled = true; };
  }, [tile.fusion, tile.study.studyInstanceUid, tile.series.seriesInstanceUid, patientKey]);

  /** 出来上がった記録を保存する。書き込みの入口はここ 1 本に絞る。 */
  const saveRecord = useCallback(async (record: RegistrationRecord) => {
    if (!patientKey) return;
    try {
      // 保存の直前に読み直す。別ウィンドウが同じ患者の記録を触っていることがある。
      const { doc, version } = await loadRegistrations(patientKey);
      await saveRegistrations(patientKey, upsertRecord(doc, record), version);
      docVersionRef.current = null; // 次回は読み直す
      setRestoreState({
        kind: "restored",
        savedAt: record.savedAt,
        accepted: record.acceptedDespiteMismatch,
      });
    } catch {
      // 保存に失敗しても表示中の位置合わせは有効。次の操作でまた試みる。
    }
  }, [patientKey]);

  /** 現在の状態を保存する（自動結果 ＋ 手動 6 値 ＋ 表示）。 */
  const persistRegistration = useCallback(async (
    registration: RegistrationResult | null,
    adjust: ManualAdjust,
  ) => {
    const refs = refsRef.current;
    if (!refs) return;
    await saveRecord({
      version: 1,
      savedAt: new Date().toISOString(),
      fixed: refs.fixed,
      moving: refs.moving,
      registration,
      adjust,
      display: {
        opacity: tile.fusion?.opacity ?? 0.5,
        lutName: null,
        wl: fusionWL,
      },
      // 承認の印は変換が入れ替わるまで引き継ぐ（`acceptedRef` の注記）。
      ...(acceptedRef.current ? { acceptedDespiteMismatch: acceptedRef.current } : {}),
    });
  }, [saveRecord, tile.fusion?.opacity, fusionWL]);

  // 自動結果 → 描画用の変換。結果が変わったときだけ作り直す（毎レンダ作ると
  // FusionImageViewer の再計算が毎レンダ走る。§10 ① と同じ落とし穴）。
  const registrationTransform = useMemo(
    () => registrationToTransform(fusionRegistration),
    [fusionRegistration],
  );

  const filterLayers = useFilterLayers(tile.id);

  // 重ねたシリーズが RT Dose なら、画像の Fusion ではなく線量の描画と操作欄を使う。
  const isDoseFusion = tile.fusion?.series.modality === "RTDOSE";
  const [doseView, setDoseView] = useState<DoseViewSettings>(DEFAULT_DOSE_VIEW);
  const [doseState, setDoseState] = useState<DoseState>({ status: "loading" });
  useEffect(() => { setDoseView(DEFAULT_DOSE_VIEW); }, [tile.fusion?.series.seriesInstanceUid]);

  // MPR・Slicer へ渡す重ね合わせの内容（fusionShare.ts）。窓は描くたびに変わるので状態にしない。
  const fusionWindowRef = useRef<{ center: number; width: number; tone: ToneRender | null } | null>(null);
  useEffect(() => { fusionWindowRef.current = null; }, [tile.fusion?.series.seriesInstanceUid]);
  const handleFusionDrawWindow = useCallback((w: { center: number; width: number; tone: ToneRender | null }) => {
    fusionWindowRef.current = w;
  }, []);
  const fusionShareRef = useRef<() => SharedFusion | null>(() => null);
  fusionShareRef.current = () => {
    const fusion = tile.fusion;
    if (!fusion || isDoseFusion || !fusionSpatial) return null;
    const uid = fusion.series.seriesInstanceUid;
    const drawn = fusionWindowRef.current;
    return {
      fgStudyUid: fusion.study.studyInstanceUid,
      fgSeriesUid: uid,
      label: fusionFgLabel,
      c: fusionC,
      t: fusionT,
      lut: fusionLut,
      opacity: fusion.opacity,
      blend: fusionBlendCss(fusion.blend),
      window: fusionWL ?? (drawn ? { center: drawn.center, width: drawn.width } : null),
      tone: drawn?.tone ?? null,
      adjust: fusionAdjust,
      registration: fusionRegistration,
      suv: getSuv(uid) ?? null,
      spacing: knownSpacing(uid) ?? null,
    };
  };
  useEffect(
    () => registerFusionShare(tile.id, tile.series.seriesInstanceUid, () => fusionShareRef.current()),
    [tile.id, tile.series.seriesInstanceUid],
  );

  const renderFusionOverlay = useMemo<RenderOverlay | undefined>(() => {
    if (!tile.fusion) return undefined;
    const fusion = tile.fusion;
    if (isDoseFusion) {
      return (ctx) => (
        <DoseOverlayViewer
          studyUid={fusion.study.studyInstanceUid}
          seriesUid={fusion.series.seriesInstanceUid}
          sopInstanceUid={fusion.instances[0]?.sopInstanceUid}
          rect={ctx.rect}
          baseImageId={ctx.imageId}
          viewportId={ctx.viewportId}
          opacity={fusion.opacity}
          view={doseView}
          onState={setDoseState}
        />
      );
    }
    return (ctx) => (
      <FusionImageViewer
        rect={ctx.rect}
        baseImageId={ctx.imageId}
        baseIndex={ctx.index}
        baseCount={ctx.count}
        viewportId={ctx.viewportId}
        instances={fusion.instances}
        mode={mode}
        studyUid={fusion.study.studyInstanceUid}
        seriesUid={fusion.series.seriesInstanceUid}
        overlayC={fusionC}
        overlayT={fusionT}
        lut={fusionLut}
        opacity={fusion.opacity}
        blend={fusion.blend}
        windowCenter={fusionWL?.center ?? null}
        windowWidth={fusionWL?.width ?? null}
        isolineLevel={isolineOn ? isolineLevel : null}
        adjust={fusionAdjust}
        registration={registrationTransform}
        onAutoWL={handleFusionAutoWL}
        onSpatialChange={setFusionSpatial}
        onLayoutChange={setFusionLayout}
        voiTone
        onToneChange={setFusionTone}
        onDrawWindow={handleFusionDrawWindow}
      />
    );
  }, [tile.fusion, mode, fusionC, fusionT, fusionLut, fusionWL, isolineOn, isolineLevel, fusionAdjust,
      registrationTransform, handleFusionAutoWL, isDoseFusion, doseView]);

  // フィルタ層（LoG の派生画像の色分け重ね）。前景の Fusion とは独立に、層の数だけ同じ部品を並べる。
  // しきい値＝窓の下限（それ以下は透明）。層どうしはスクリーン合成で重なる。
  const renderOverlayAll = useMemo<RenderOverlay | undefined>(() => {
    if (filterLayers.length === 0) return renderFusionOverlay;
    return (ctx) => (
      <>
        {renderFusionOverlay?.(ctx)}
        {filterLayers.map((l, i) => {
          if (!l.visible) return null;
          const w = layerWindow(l.side, l.threshold, l.maxAbs);
          return (
            <FusionImageViewer
              key={l.id}
              rect={ctx.rect}
              baseImageId={ctx.imageId}
              baseIndex={ctx.index}
              baseCount={ctx.count}
              viewportId={layerProbeKey(ctx.viewportId, i)}
              instances={l.instances}
              mode={mode}
              studyUid={l.study.studyInstanceUid}
              seriesUid={l.series.seriesInstanceUid}
              overlayC={0}
              overlayT={0}
              lut={singleColorLut(l.color)}
              opacity={l.opacity}
              mixBlendMode="screen"
              windowCenter={w.center}
              windowWidth={w.width}
              invertValues={w.invert}
              probeLabel={`r${l.rMm}`}
            />
          );
        })}
      </>
    );
  }, [filterLayers, renderFusionOverlay, mode]);

  // ── タイルヘッダー DnD（タイル並び替え） ──

  const handleHeaderDragStart = (e: React.DragEvent<HTMLDivElement>) => {
    _dragPayload = { type: "tile", patientKey, tileId: tile.id };
    e.dataTransfer.effectAllowed = "move";
    setGhostImage(e, seriesLabel);
  };
  const handleHeaderDragEnd = () => {
    _resetDragState();
  };

  // ── タイルボディ ドロップゾーン ──

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (!_dragPayload) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    const zone = getDropZone(e);
    setDropZone(zone);
  };
  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setDropZone(null);
  };
  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    const zone = getDropZone(e);
    setDropZone(null);
    onDrop(tile.id, zone);
  };

  // ドロップゾーンに応じたオーバーレイスタイル
  const overlayStyle = ((): React.CSSProperties | null => {
    if (!dropZone || dropZone === "none") return null;
    const base: React.CSSProperties = {
      position: "absolute", inset: 0, pointerEvents: "none", zIndex: 10, borderRadius: 7,
    };
    if (dropZone === "center") {
      return { ...base, background: "rgba(11,92,173,0.15)", outline: "2px dashed #0b5cad" };
    }
    if (dropZone === "before") {
      return {
        ...base,
        background: "linear-gradient(to right, rgba(11,92,173,0.22) 30%, transparent 70%)",
        borderLeft: "4px solid #0b5cad",
      };
    }
    return {
      ...base,
      background: "linear-gradient(to left, rgba(11,92,173,0.22) 30%, transparent 70%)",
      borderRight: "4px solid #0b5cad",
    };
  })();

  return (
    <div
      data-tile-id={tile.id}
      onPointerDownCapture={onFocusTile}
      style={{
        ...tileBox,
        // 全患者モード: 患者の色で太い枠。同期（青 outline）・選択（橙の影）とは別の経路（border）で出す。
        ...(patientTag ? { border: `${PATIENT_BORDER_PX}px solid ${patientTag.color.solid}` } : null),
        outline: syncActive ? "2px solid #0b5cad" : undefined,
        // 選択中はオレンジのリングで明示（sync の青アウトラインと併存可能）。
        boxShadow: selected
          ? "0 0 0 3px #ff9800"
          : flash && patientTag
            ? `0 0 0 4px ${patientTag.color.solid}`
            : undefined,
        position: "relative",
        ...(solo ? { position: "absolute", inset: 0, height: "auto", zIndex: 2 } : null),
        ...(hiddenBySolo ? { visibility: "hidden" } : null),
      }}
      // Shift+左クリックは選択に使うので、画面の文字がまとめて選ばれないように、押した時点で止める。
      // preventDefault はイベントを止めないので、画像のツールには今までどおり届く。
      onMouseDownCapture={(e) => {
        if (!blocksTextSelection(e)) return;
        e.preventDefault();
        window.getSelection()?.removeAllRanges();
      }}
      // Shift+左クリックで選択トグル（W/L 等のツールは単純クリックでは実質無変化）。
      onClick={(e) => {
        if (e.shiftKey && e.button === 0) {
          e.preventDefault();
          onToggleSelect();
        }
      }}
      // タイル枠の右クリックでツールパネル切替メニュー。画像キャンバス上は
      // cornerstone の右ドラッグ Zoom を優先するため、ハンドラ側で除外する。
      onContextMenu={onFrameContextMenu}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {overlayStyle && (
        <div style={overlayStyle}>
          {dropZone === "center" && (
            <div
              style={{
                position: "absolute",
                top: "50%",
                left: "50%",
                transform: "translate(-50%, -50%)",
                color: "#0b5cad",
                fontSize: 12,
                fontWeight: 600,
                pointerEvents: "none",
                whiteSpace: "nowrap",
                background: "rgba(255,255,255,0.75)",
                padding: "2px 8px",
                borderRadius: 4,
              }}
            >
              {t("viewer2d.drop.center")}
            </div>
          )}
        </div>
      )}

      {/* ── ヘッダー（ドラッグハンドル） ── */}
      <div
        style={{
          ...tileHead,
          cursor: "grab",
          ...(patientTag ? { background: patientTag.color.tint, borderBottom: `1px solid ${patientTag.color.solid}` } : null),
        }}
        draggable
        onDragStart={handleHeaderDragStart}
        onDragEnd={handleHeaderDragEnd}
        onDoubleClick={(e) => {
          // ヘッダ内のボタン（書き出し・コピー・Sync・削除）の連打では切り替えない。
          if ((e.target as HTMLElement).closest("button,[role='button']")) return;
          onToggleSolo();
        }}
      >
        <span
          style={tileTitle}
          title={solo ? t("viewer2d.tile.soloExit") : t("viewer2d.tile.soloEnter")}
        >
          {solo ? "◱ " : ""}
          {patientTag && (
            <>
              <span
                aria-hidden="true"
                style={{ ...patientBadge, background: patientTag.color.solid, color: patientTag.color.onSolid }}
              >{patientTag.initial}</span>
              <strong data-testid="tile-patient-label" title={`${patientTag.name} ${patientTag.id}`.trim()} style={patientNameText}>
                {patientTag.name || patientTag.id || "—"}
              </strong>
              {patientTag.name && patientTag.id && patientTag.id !== patientTag.name ? (
                <span style={patientIdText}>{patientTag.id}</span>
              ) : null}
              {" · "}
            </>
          )}
          {priorRole && (
            <strong data-testid={`tile-prior-role-${priorRole}`}>{t(`priorCompare.role.${priorRole}`)} </strong>
          )}
          {[dateLabel, studyDesc, seriesLabel].filter(Boolean).join(" / ")}
        </span>

        {/* 画像エクスポート用ドラッグハンドル。
            ドラッグ → 外部(デスクトップ/他アプリ)へ PNG をネイティブドラッグ保存。
            クリック → 画像の書き出し窓。 */}
        <span
          role="button"
          tabIndex={0}
          draggable
          onDragStart={(e) => { e.stopPropagation(); startTileDrag(e, tile.id, seriesLabel); }}
          onClick={(e) => { e.stopPropagation(); onExportImage(); }}
          style={{ ...xbtn, cursor: "grab", fontSize: 13, lineHeight: 1, display: "inline-flex", alignItems: "center", justifyContent: "center" }}
          title={t("viewer2d.exportDrag")}
          data-testid="tile-capture-download"
        >
          ⤓
        </span>
        <span
          role="button"
          tabIndex={0}
          onClick={(e) => {
            e.stopPropagation();
            void copyTileImageAsking(tile.id, t);
          }}
          style={{ ...xbtn, fontSize: 12, lineHeight: 1, display: "inline-flex", alignItems: "center", justifyContent: "center" }}
          title={t("viewer2d.copyImage")}
          data-testid="tile-copy-image"
        >
          📋
        </span>

        {/* Sync トグルボタン（動画タイルは同期の対象外なので押せない） */}
        <button
          onClick={(e) => { e.stopPropagation(); onSyncToggle(); }}
          disabled={isVideoTile}
          data-testid="tile-sync-toggle"
          style={{
            ...xbtn,
            color: tile.syncEnabled && !isVideoTile ? "#0b5cad" : "#8a98a6",
            border: tile.syncEnabled && !isVideoTile ? "1px solid #b0cce8" : "1px solid #cdd5de",
            background: tile.syncEnabled && !isVideoTile ? "#eef4fc" : "#fff",
            fontSize: 14,
            lineHeight: 1,
            ...(isVideoTile ? { opacity: 0.45, cursor: "not-allowed" } : null),
          }}
          title={t(isVideoTile ? "viewer2d.sync.videoUnsupported" : "viewer2d.sync.toggle")}
        >
          🔗
        </button>

        <button onClick={onRemove} style={xbtn} title={t("viewer2d.removeTile")}>
          ×
        </button>
      </div>

      {/* ── コンテンツ（ベース＋ Fusion オーバーレイは Viewer2D 内で base 画像に重畳） ── */}
      <div style={{ flex: 1, minHeight: 0, position: "relative", display: "flex", flexDirection: "column" }}>
        {/* web/standalone とも SeriesViewer（StackViewport）で表示。web はピクセルを BFF(WADO-RS)経由で取得。
            Fusion は web/standalone 共通で有効（imageId/layout 取得は mode を見て切り替わる）。 */}
        <SeriesViewer
          instances={tile.instances}
          mode={mode}
          studyUid={tile.study.studyInstanceUid}
          seriesUid={tile.series.seriesInstanceUid}
          fillHeight
          showControls={panelOpen}
          scaleBar={scaleBar}
          onShowControlsChange={setPanelOpen}
          syncEnabled={syncEnabled}
          referenceLinesEnabled={referenceLinesEnabled}
          referenceLabel={seriesLabel}
          commandKey={commandKey}
          patientKey={patientKey}
          seriesLabel={seriesLabel}
          onDimChange={(c, tIdx, z) => {
            bgDimsRef.current = { c, t: tIdx };
            onDimChange(c, tIdx, z);
            if (tile.transient) onTransientDim(tile.transient, c, z);
          }}
          renderFusionOverlay={renderOverlayAll}
          // タスク・ランチャー（A13-2）の依頼を引き受けるのは**このタイルだけ**
          // （StudyList のプレビューに取られないようにする）。
          acceptsTaskLaunch
          range={tile.range}
          concat={tile.concat}
          layoutOverride={tile.transient?.layout}
          onRangeEdit={onRangeEdit}
          onRangeClear={onRangeClear}
        />
        <AiGeneratedBadge seriesUid={tile.series.seriesInstanceUid} />
      </div>

      {/* Fusion コントロールバー。ツールパネルの一部として扱い、タイルの開閉（panelOpen）に追従させる
          （Fusion 直後でもパネル非表示中はツールとして出さない）。
          今後、画像に付随するツールパネルを追加する場合も同様に panelOpen で束ねること。 */}
      {panelOpen && tile.fusion && isDoseFusion && (
        <DoseControlBar
          label={tile.fusion.series.seriesDescription || `#${tile.fusion.series.seriesNumber ?? "?"}`}
          state={doseState}
          opacity={tile.fusion.opacity}
          view={doseView}
          onOpacityChange={(v) => onFusionChange({ ...tile.fusion!, opacity: v })}
          onViewChange={setDoseView}
          onRemove={() => onFusionChange(undefined)}
        />
      )}
      {panelOpen && tile.fusion && !isDoseFusion && (
        <FusionControlBar
          seriesLabel={
            tile.fusion.series.seriesDescription ||
            `#${tile.fusion.series.seriesNumber ?? "?"} ${tile.fusion.series.modality ?? ""}`.trim()
          }
          opacity={tile.fusion.opacity}
          fusionC={fusionC}
          fusionT={fusionT}
          nC={fusionLayout.nC}
          nT={fusionLayout.nT}
          cDimension={fusionLayout.cDimension}
          tDimension={fusionLayout.tDimension}
          fusionLut={fusionLut}
          wl={fusionWL ?? fusionAutoWL}
          tone={fusionTone}
          isolineOn={isolineOn}
          isolineLevel={isolineLevel}
          isolineEnabled={fusionSpatial}
          onIsolineToggle={(on, seed) => {
            setIsolineOn(on);
            if (on && isolineLevel == null) setIsolineLevel(seed);
          }}
          onIsolineLevelChange={setIsolineLevel}
          adjust={fusionAdjust}
          adjustEnabled={fusionSpatial}
          onOpacityChange={(v) => onFusionChange({ ...tile.fusion!, opacity: v })}
          blend={fusionBlendCss(tile.fusion.blend)}
          onBlendChange={(b) => onFusionChange({ ...tile.fusion!, blend: b })}
          onSaveImage={() => setFusionCalcOpen(true)}
          onCChange={setFusionC}
          onTChange={setFusionT}
          onLutChange={setFusionLut}
          onWLChange={(center, width) => setFusionWL({ center, width })}
          onWLAuto={() => { setFusionWL(null); fusionAutoWLSeeded.current = false; }}
          onAdjustChange={(a) => { setFusionAdjust(a); void persistRegistration(fusionRegistration, a); }}
          registered={!!fusionRegistration}
          onOpenRegistration={() => setRegistrationOpen(true)}
          onRemove={() => onFusionChange(undefined)}
        />
      )}

      {/* 保存済みの位置合わせの状態。★ stale は「当てていない」ことを必ず見せる。 */}
      {panelOpen && <FilterLayerBar tileId={tile.id} />}

      {panelOpen && tile.fusion && restoreState.kind !== "none" && (
        <div style={restoreState.kind === "stale" ? restoreStaleBar : restoreBar}>
          {restoreState.kind === "restored" ? (
            <span>
              {t("registration.restored", { at: formatDateTime(restoreState.savedAt) })}
              {/* 承認済みの記録は、そうと分かるようにする。データに印だけ残して
                  画面に出さないと、利用者からは普通の復元と区別がつかない。 */}
              {restoreState.accepted && (
                <span style={{ marginLeft: 6, opacity: 0.85 }}>
                  {t("registration.acceptedNote", {
                    at: formatDateTime(restoreState.accepted.at),
                  })}
                </span>
              )}
            </span>
          ) : (
            <>
              <span>
                {t("registration.staleWarning", {
                  what: restoreState.changed
                    .map((c) => (c === "fixed" ? t("registration.fixed") : t("registration.moving")))
                    .join(" / "),
                })}
              </span>
              <button
                style={{ ...fusionAutoBtn, flex: "none", marginLeft: 6 }}
                onClick={() => {
                  const r = restoreState.record;
                  setFusionRegistration(r.registration);
                  setFusionAdjust(r.adjust);
                  // 表示を戻すだけでは、次に開いたときにまた同じ判断を求められる。
                  // 承認の事実ごと保存し直して、この問いを終わらせる。
                  const refs = refsRef.current;
                  if (refs) {
                    const accepted = acceptRecordForCurrentInput(
                      r, refs.fixed, refs.moving, restoreState.changed, new Date().toISOString(),
                    );
                    acceptedRef.current = accepted.acceptedDespiteMismatch ?? null;
                    setRestoredResultAt(r.registration ? r.savedAt : null);
                    void saveRecord(accepted);
                  } else {
                    setRestoreState({ kind: "restored", savedAt: r.savedAt });
                  }
                }}
              >
                {t("registration.applyAnyway")}
              </button>
              <button
                style={{ ...fusionAutoBtn, flex: "none", marginLeft: 4 }}
                onClick={() => setRestoreState({ kind: "none" })}
              >
                {t("registration.dismiss")}
              </button>
            </>
          )}
        </div>
      )}

      {fusionCalcOpen && tile.fusion && (
        <FusionCalcDialog
          mode={mode}
          background={{
            study: tile.study, series: tile.series, instances: tile.instances,
            c: bgDimsRef.current.c, t: bgDimsRef.current.t,
          }}
          foreground={{
            study: tile.fusion.study, series: tile.fusion.series, instances: tile.fusion.instances,
            c: fusionC, t: fusionT,
          }}
          registration={registrationTransform}
          adjust={fusionAdjust}
          initialOp={initialCalcOp(fusionBlendCss(tile.fusion.blend))}
          onClose={() => setFusionCalcOpen(false)}
        />
      )}

      {/* 自動位置合わせのパネル（設計 §12）。タイル内に絶対配置する。 */}
      {registrationOpen && tile.fusion && (
        <RegistrationPanel
          viewerMode={mode}
          fixed={{
            study: tile.study, series: tile.series, instances: tile.instances,
            c: 0, t: 0,
          }}
          moving={{
            study: tile.fusion.study, series: tile.fusion.series,
            instances: tile.fusion.instances, c: fusionC, t: fusionT,
          }}
          result={fusionRegistration}
          restoredAt={restoredResultAt}
          onResult={(r) => {
            setFusionRegistration(r);
            // 新しい変換は**現在の入力に対して**計算されたものなので、
            // 「他人の入力で計算された」という印はここで落とす。
            acceptedRef.current = null;
            // この場で計算した（あるいは SRO から読み込んだ）結果なので、もう復元ではない。
            setRestoredResultAt(null);
            void persistRegistration(r, fusionAdjust);
          }}
          onClose={() => setRegistrationOpen(false)}
        />
      )}
    </div>
  );
}

// ── FusionControlBar ─────────────────────────────────────────

function FusionControlBar({
  seriesLabel,
  opacity,
  fusionC,
  fusionT,
  nC,
  nT,
  cDimension,
  tDimension,
  fusionLut,
  wl,
  tone,
  isolineOn,
  isolineLevel,
  isolineEnabled,
  onIsolineToggle,
  onIsolineLevelChange,
  adjust,
  adjustEnabled,
  registered,
  onOpenRegistration,
  onOpacityChange,
  blend,
  onBlendChange,
  onSaveImage,
  onCChange,
  onTChange,
  onLutChange,
  onWLChange,
  onWLAuto,
  onAdjustChange,
  onRemove,
}: {
  seriesLabel: string;
  opacity: number;
  fusionC: number;
  fusionT: number;
  nC: number;
  nT: number;
  cDimension?: string | null;
  tDimension?: string | null;
  fusionLut: LutData | null;
  /** 現在のオーバーレイ W/L（上書き値 or 既定値）。 */
  wl: { center: number; width: number } | null;
  /** 前景に当たっている階調（線形は null）。 */
  tone: "sigmoid" | "voilut" | null;
  /** 等値線（前景の表示単位の値で 1 本）。空間 Fusion のときだけ効く。 */
  isolineOn: boolean;
  isolineLevel: number | null;
  isolineEnabled: boolean;
  /** ON にするとき、値が未設定なら seed（現在の W/L の中心）を初期値にする。 */
  onIsolineToggle: (on: boolean, seed: number | null) => void;
  onIsolineLevelChange: (v: number) => void;
  /** 手動位置合わせの 6 パラメータ（`fw/registration-design.md` R1）。 */
  adjust: ManualAdjust;
  /** 空間 Fusion のときだけ位置合わせが効く。false ならコントロールを無効化する。 */
  adjustEnabled: boolean;
  /** 自動位置合わせ（R3）の結果が適用されているか。行に表示を出すだけ。 */
  registered: boolean;
  /** 自動位置合わせのパネルを開く。 */
  onOpenRegistration: () => void;
  onOpacityChange: (v: number) => void;
  blend: FusionBlend;
  onBlendChange: (b: FusionBlend) => void;
  /** 差分・乗算の画素値演算を新規シリーズとして保存するダイアログを開く。 */
  onSaveImage: () => void;
  onCChange: (v: number) => void;
  onTChange: (v: number) => void;
  onLutChange: (lut: LutData | null) => void;
  /** オーバーレイ W/L を上書き。 */
  onWLChange: (center: number, width: number) => void;
  /** オーバーレイ W/L を自動（DICOM 既定）に戻す。 */
  onWLAuto: () => void;
  /** 手動位置合わせの更新。 */
  onAdjustChange: (a: ManualAdjust) => void;
  onRemove: () => void;
}) {
  const { t } = useI18n();
  const [showLutDialog, setShowLutDialog] = useState(false);
  const [showAdjust, setShowAdjust] = useState(false);
  const adjusted = !isZeroAdjust(adjust);
  // W/L 入力の下書き（wl が更新されたら同期）。
  const [wlText, setWlText] = useState("");
  const [wwText, setWwText] = useState("");
  useEffect(() => {
    setWlText(wl ? String(Math.round(wl.center * 100) / 100) : "");
    setWwText(wl ? String(Math.round(wl.width * 100) / 100) : "");
  }, [wl?.center, wl?.width]);
  const applyWL = () => {
    const c = Number(wlText);
    const w = Number(wwText);
    // 階調の表示中は、値を変えずに欄を離れただけなら窓を変えたことにしない（VOI LUT が線形になるため）。
    const unchanged = !!wl && wlText === String(Math.round(wl.center * 100) / 100) && wwText === String(Math.round(wl.width * 100) / 100);
    if (tone && unchanged) return;
    if (Number.isFinite(c) && Number.isFinite(w) && w > 0) onWLChange(c, w);
  };
  // 等値線の値の下書き（確定は Enter・blur）。
  const [isoText, setIsoText] = useState("");
  useEffect(() => {
    setIsoText(isolineLevel != null ? String(Math.round(isolineLevel * 1000) / 1000) : "");
  }, [isolineLevel]);
  const applyIso = () => {
    const v = Number(isoText);
    if (isoText.trim() !== "" && Number.isFinite(v) && v !== isolineLevel) onIsolineLevelChange(v);
  };
  return (
    <OverflowRow style={fusionBar} moreTestId="fusion-bar-more">
      <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
        <span style={{ fontSize: 11, color: "#0b5cad", flex: "none" }}>🔀</span>
        <span
          style={{
            fontSize: 11,
            color: "#33404d",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            flex: 1,
            minWidth: 0,
          }}
        >
          {seriesLabel}
        </span>
      </div>

      {/* 透過度 */}
      <div style={{ display: "flex", alignItems: "center", gap: 6, flex: "none" }}>
        <span style={{ fontSize: 11, color: "#5a6672", flex: "none" }}>{t("viewer2d.fusion.opacity")}</span>
        <input
          type="range"
          min={0}
          max={100}
          value={Math.round(opacity * 100)}
          onChange={(e) => onOpacityChange(Number(e.target.value) / 100)}
          style={{ width: 70 }}
        />
        <span style={{ fontSize: 11, color: "#5a6672", minWidth: 28, textAlign: "right" }}>
          {Math.round(opacity * 100)}%
        </span>

        {/* 重ね方（表示上の合成。画素値の引き算ではない） */}
        <select
          value={blend}
          onChange={(e) => onBlendChange(fusionBlendCss(e.target.value))}
          title={t("fusion.blend.help")}
          aria-label={t("fusion.blend")}
          data-testid="fusion-blend"
          style={{ fontSize: 11, flex: "none" }}
        >
          {FUSION_BLENDS.map((b) => (
            <option key={b} value={b}>{t(`fusion.blend.${b}`)}</option>
          ))}
        </select>

        {/* LUT ボタン */}
        <div style={{ display: "flex", alignItems: "center", gap: 3, flex: "none" }}>
          {fusionLut && (
            <div
              style={{
                width: 36,
                height: 11,
                border: "1px solid #b0b8c4",
                borderRadius: 2,
                overflow: "hidden",
                flexShrink: 0,
              }}
            >
              <ColorBar lut={fusionLut} />
            </div>
          )}
          <button
            onClick={() => setShowLutDialog(true)}
            style={{
              fontSize: 11,
              padding: "1px 6px",
              borderRadius: 3,
              border: "1px solid #c0c8d4",
              background: fusionLut ? "#e8f0fc" : "#f5f7fa",
              color: fusionLut ? "#0b5cad" : "#5a6672",
              cursor: "pointer",
              lineHeight: 1.4,
            }}
          >
            {t("viewer2d.fusion.lut")}
          </button>
        </div>
      </div>

      {/* 差分・乗算は表示上の合成であること（画素値は元の背景のまま）を常に見せる。画像として残す操作もここ。 */}
      {blend !== "normal" && (
        <div
          role="note"
          data-testid="fusion-blend-info"
          title={t("fusion.blend.info.detail")}
          style={{
            flexBasis: "100%", display: "flex", alignItems: "center", gap: 6, fontSize: 11, color: "#33404d",
            background: "#e3eefb", border: "1px solid #b9d2f0", borderRadius: 3, padding: "2px 6px", minWidth: 0,
          }}
        >
          <span aria-hidden="true" style={{ color: "#0b5cad", flex: "none" }}>ⓘ</span>
          <span style={{ flex: 1, minWidth: 0 }}>{t("fusion.blend.info")}</span>
          <button
            type="button"
            onClick={onSaveImage}
            disabled={!adjustEnabled}
            title={adjustEnabled ? t("fusion.blend.saveImage.title") : t("fusion.blend.saveImage.unavailable")}
            data-testid="fusion-blend-save-image"
            style={{
              fontSize: 11, padding: "1px 6px", borderRadius: 3, border: "1px solid #c0c8d4", background: "#f5f7fa",
              color: "#0b5cad", cursor: adjustEnabled ? "pointer" : "not-allowed", flex: "none", lineHeight: 1.4,
            }}
          >
            {t("fusion.blend.saveImage")}
          </button>
        </div>
      )}

      {showLutDialog && (
        <LutDialog
          currentLutName={fusionLut?.name ?? null}
          onSelect={(lut) => onLutChange(lut)}
          onClose={() => setShowLutDialog(false)}
        />
      )}

      {/* オーバーレイ W/L（Fusion 後に前景のコントラストを調整） */}
      <div style={{ display: "flex", alignItems: "center", gap: 4, flex: "none" }}>
        <span style={{ fontSize: 11, color: "#5a6672" }}>{t("viewer2d.fusion.wl")}</span>
        <input
          type="number"
          value={wlText}
          onChange={(e) => setWlText(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") applyWL(); }}
          onBlur={applyWL}
          title="WL"
          style={fusionNumInput}
        />
        <span style={{ fontSize: 11, color: "#8a94a2" }}>/</span>
        <input
          type="number"
          value={wwText}
          onChange={(e) => setWwText(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") applyWL(); }}
          onBlur={applyWL}
          title="WW"
          style={fusionNumInput}
        />
        <button onClick={onWLAuto} title={t("viewer2d.fusion.wlAuto")} style={fusionAutoBtn}>
          {t("viewer2d.wl.adjust.auto")}
        </button>
        {tone && <ToneBadge kind={tone} testId="fusion-voi-tone" />}
      </div>

      {/* 等値線（前景が指定値をとる位置に線を重ねる。前景の表示単位で入力） */}
      <div
        style={{ display: "flex", alignItems: "center", gap: 4, flex: "none", opacity: isolineEnabled ? 1 : 0.5 }}
        title={isolineEnabled ? t("viewer2d.fusion.isolineNote") : t("viewer2d.fusion.isoline.unavailable")}
      >
        <label style={{ display: "flex", alignItems: "center", gap: 3, fontSize: 11, color: "#5a6672" }}>
          <input
            type="checkbox"
            data-testid="fusion-isoline-toggle"
            checked={isolineOn && isolineEnabled}
            disabled={!isolineEnabled}
            onChange={(e) => onIsolineToggle(e.target.checked, wl ? wl.center : null)}
          />
          {t("viewer2d.fusion.isoline")}
        </label>
        <input
          type="number"
          data-testid="fusion-isoline-value"
          value={isoText}
          disabled={!isolineEnabled || !isolineOn}
          onChange={(e) => setIsoText(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") applyIso(); }}
          onBlur={applyIso}
          style={fusionNumInput}
        />
      </div>

      {/* 手動位置合わせ（fw/registration-design.md R1） */}
      <button
        data-testid="fusion-adjust-toggle"
        onClick={() => setShowAdjust((v) => !v)}
        disabled={!adjustEnabled}
        title={adjustEnabled ? t("viewer2d.fusion.adjust.title") : t("viewer2d.fusion.adjust.unavailable")}
        style={{
          ...fusionAutoBtn,
          flex: "none",
          cursor: adjustEnabled ? "pointer" : "not-allowed",
          opacity: adjustEnabled ? 1 : 0.5,
          background: adjusted ? "#e8f0fc" : "#f5f7fa",
          color: adjusted ? "#0b5cad" : "#5a6672",
        }}
      >
        ⊹ {t("viewer2d.fusion.adjust")}{adjusted ? " •" : ""}
      </button>

      {/* C スライダー（マルチチャンネルのとき） */}
      {nC > 1 && (
        <div style={{ display: "flex", alignItems: "center", gap: 4, flex: "none" }}>
          <span style={{ fontSize: 11, color: "#5a6672" }}>
            C {fusionC + 1}/{nC}{cDimension ? ` (${cDimension})` : ""}
          </span>
          <input
            type="range"
            min={0}
            max={nC - 1}
            value={fusionC}
            onChange={(e) => onCChange(Number(e.target.value))}
            style={{ width: 60 }}
          />
        </div>
      )}

      {/* T スライダー（時系列のとき） */}
      {nT > 1 && (
        <div style={{ display: "flex", alignItems: "center", gap: 4, flex: "none" }}>
          <span style={{ fontSize: 11, color: "#5a6672" }}>
            T {fusionT + 1}/{nT}{tDimension ? ` (${tDimension})` : ""}
          </span>
          <input
            type="range"
            min={0}
            max={nT - 1}
            value={fusionT}
            onChange={(e) => onTChange(Number(e.target.value))}
            style={{ width: 60 }}
          />
        </div>
      )}

      <button onClick={onRemove} style={fusionRemoveBtn} title={t("viewer2d.fusion.remove")}>
        ×
      </button>

      {/* 位置合わせの数値入力。flexBasis:100% で独立した行になる（バーは flexWrap:wrap）。 */}
      {showAdjust && adjustEnabled && (
        <div style={fusionAdjustRow}>
          <span style={{ fontSize: 11, color: "#5a6672", flex: "none" }}>
            {t("viewer2d.fusion.adjust.translate")}
          </span>
          <AdjustNumber label="X" value={adjust.tx} step={1} testId="fusion-adjust-tx" onChange={(v) => onAdjustChange({ ...adjust, tx: v })} />
          <AdjustNumber label="Y" value={adjust.ty} step={1} testId="fusion-adjust-ty" onChange={(v) => onAdjustChange({ ...adjust, ty: v })} />
          <AdjustNumber label="Z" value={adjust.tz} step={1} testId="fusion-adjust-tz" onChange={(v) => onAdjustChange({ ...adjust, tz: v })} />

          <span style={{ fontSize: 11, color: "#5a6672", flex: "none", marginLeft: 6 }}>
            {t("viewer2d.fusion.adjust.rotate")}
          </span>
          <AdjustNumber label="X" value={adjust.rx} step={1} testId="fusion-adjust-rx" onChange={(v) => onAdjustChange({ ...adjust, rx: v })} />
          <AdjustNumber label="Y" value={adjust.ry} step={1} testId="fusion-adjust-ry" onChange={(v) => onAdjustChange({ ...adjust, ry: v })} />
          <AdjustNumber label="Z" value={adjust.rz} step={1} testId="fusion-adjust-rz" onChange={(v) => onAdjustChange({ ...adjust, rz: v })} />

          <button
            onClick={() => onAdjustChange(ZERO_ADJUST)}
            disabled={!adjusted}
            style={{ ...fusionAutoBtn, flex: "none", marginLeft: 6, opacity: adjusted ? 1 : 0.5 }}
          >
            {t("viewer2d.fusion.adjust.reset")}
          </button>
          <button
            onClick={onOpenRegistration}
            style={{ ...fusionAutoBtn, flex: "none", marginLeft: 6 }}
            title={t("registration.openHint")}
          >
            {t("registration.open")}
          </button>
          {registered && (
            <span style={{ fontSize: 10, color: "#2b6cb0", flex: "none", marginLeft: 4 }}>
              {t("registration.applied")}
            </span>
          )}
          <span style={{ fontSize: 10, color: "#8a94a2", flex: "none", marginLeft: 6 }}>
            {t("viewer2d.fusion.adjust.hint")}
          </span>
        </div>
      )}
    </OverflowRow>
  );
}

/**
 * 位置合わせ用の数値入力。
 *
 * <p>プレビューを即時に効かせたいので `onChange` で親へ流すが、そのまま props を text へ書き戻すと
 * 入力途中（`-` や `1.` や空文字）が潰れてマイナス値が打てなくなる。
 * **フォーカス中は props からの同期を止める**ことで、即時反映と自由な入力を両立させている。
 */
function AdjustNumber({
  label, value, step, onChange, testId,
}: {
  testId?: string;
  label: string;
  value: number;
  step: number;
  onChange: (v: number) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(String(value));
  useEffect(() => {
    if (document.activeElement !== ref.current) setText(String(value));
  }, [value]);
  return (
    <label style={{ display: "flex", alignItems: "center", gap: 2, flex: "none" }}>
      <span style={{ fontSize: 11, color: "#8a94a2" }}>{label}</span>
      <input
        ref={ref}
        data-testid={testId}
        type="number"
        step={step}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          const n = Number(e.target.value);
          if (e.target.value.trim() !== "" && Number.isFinite(n)) onChange(n);
        }}
        onBlur={() => setText(String(value))}
        style={fusionAdjustInput}
      />
    </label>
  );
}

// ── StudyBrowser（左パネル） ───────────────────────────────────

/**
 * 左パネル: 患者のスタディ一覧ツリー＋シリーズ追加。
 *
 * - initialPatientId が設定されると自動的にその患者の全スタディを取得してツリーを構成する。
 * - initialStudyUid が設定されると対応するスタディノードを自動展開する。
 * - 手動検索フォームで別患者のスタディを追加検索することもできる。
 */
const THUMBS_KEY = "graphy-series-thumbs";

function StudyBrowser({
  patients,
  onAdd,
  onOpenRange,
  onOpenConcat,
  onOpenPhases,
  hidden,
  activeKey,
  global,
  colors,
  onRemoveTile,
  viewerMode,
  initialPatientId,
  initialPatientName,
  initialStudyUid,
}: {
  patients: PatientSession[];
  onAdd: (study: Study, series: Series) => void;
  onOpenRange: (study: Study, series: Series) => void;
  onOpenConcat: (picks: ConcatPick[]) => void;
  onOpenPhases: (picks: ConcatPick[]) => void;
  /** true で非表示。アンマウントはしない（検索結果・チェック・展開を保つ）。 */
  hidden: boolean;
  activeKey: string | null;
  /** 全患者モード（「表示中」に全患者のタイルを出す）。 */
  global: boolean;
  colors: PatientColorMap;
  onRemoveTile: (patientKey: string, tileId: string) => void;
  viewerMode: "standalone" | "web";
  initialPatientId?: string | null;
  initialPatientName?: string | null;
  initialStudyUid?: string | null;
}) {
  const { t } = useI18n();
  // シリーズ行のサムネイル（既定 ON。OFF なら従来の文字だけの行）。
  const [thumbs, setThumbs] = useState<boolean>(() => {
    try { return localStorage.getItem(THUMBS_KEY) !== "0"; } catch { return true; }
  });
  const toggleThumbs = useCallback(() => {
    setThumbs((v) => {
      try { localStorage.setItem(THUMBS_KEY, v ? "0" : "1"); } catch { /* 保存できなくても動く */ }
      return !v;
    });
  }, []);
  const [patientId, setPatientId] = useState("");
  const [patientName, setPatientName] = useState("");
  // undefined = 未検索, null = 検索中, Study[] = 結果（空配列含む）
  const [studies, setStudies] = useState<Study[] | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  // 直近の検索フィルタと、ツリー再マウント用バージョン（新シリーズ生成後の再取得に使う）。
  // 最後に実行した取得（シリーズが増えたときに、同じ取り方でやり直す）。
  const lastQueryRef = useRef<(() => Promise<Study[]>) | null>(null);
  const [treeVersion, setTreeVersion] = useState(0);
  // 連結して開くために選んだシリーズ（選んだ順）。
  const [picked, setPicked] = useState<ConcatPick[]>([]);
  const togglePick = useCallback((study: Study, series: Series) => {
    setPicked((prev) => prev.some((p) => p.series.seriesInstanceUid === series.seriesInstanceUid)
      ? prev.filter((p) => p.series.seriesInstanceUid !== series.seriesInstanceUid)
      : [...prev, { study, series }]);
  }, []);

  // 表示中のタイル ID → それを持つ患者の鍵（行の ✓ を押して閉じるとき removeTile に要る）。
  const tileOwner = useMemo(() => {
    const owner = new Map<string, string>();
    for (const p of patients) {
      for (const tile of p.tiles) owner.set(tile.id, p.patientKey);
    }
    return owner;
  }, [patients]);

  const load = useCallback((query: () => Promise<Study[]>) => {
    lastQueryRef.current = query;
    setStudies(null);
    setError(null);
    query()
      .then(setStudies)
      .catch((e: unknown) => setError(String(e)));
  }, []);
  /** 利用者が打った条件の検索（部分一致）。 */
  const search = useCallback((filters: Parameters<typeof fetchStudies>[0]) => load(() => fetchStudies(filters)), [load]);

  // 新シリーズ生成（SEG 書出など）後に検索ツリーを再取得（studies 再検索＋StudyNode 再マウントで series 再取得）。
  useEffect(() => subscribeSeriesRefresh(() => {
    if (lastQueryRef.current !== null) {
      load(lastQueryRef.current);
      setTreeVersion((v) => v + 1);
    }
  }), [load]);

  const searchManual = () => {
    const id = patientId.trim();
    const name = patientName.trim();
    if (!id && !name) {
      setError(t("viewer2d.searchPrompt"));
      return;
    }
    // 両方入力 → ID かつ 氏名 の AND 検索。片方のみ → そのフィールドで全件検索。日付絞りなし。
    search({ patientId: id || undefined, patientName: name || undefined });
  };

  // コンテキストが来たら、その患者（無ければそのスタディ）を自動取得してツリーを構成。
  //
  // 🚨 **PatientID だけを頼りにしない。** 空の実データがある（CASE01 LAD / CASE02 LCx）。
  //    ID が空だとここが黙って何もせず、**タイルも無くツリーも空**という
  //    「2D Viewer を開いても何も出ない」状態になっていた（実機で踏んだ）。
  //    患者名 → スタディ UID の順に落ちる。スタディ UID は IHE IID 起動と同じ経路で、
  //    他の条件を無視して当該 study を返すので、**必ず 1 件は出せる**。
  const prevCtxKey = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    const key = `${initialPatientId ?? ""}|${initialPatientName ?? ""}|${initialStudyUid ?? ""}`;
    if (prevCtxKey.current === key) return;
    prevCtxKey.current = key;

    // 開いた患者の検査だけを出す。部分一致の検索をそのまま使うと、別の患者の検査が並ぶ。
    if (initialPatientId) {
      setPatientId(initialPatientId);
      load(() => fetchStudiesOfPatient(initialPatientId)); // 日付フィルタなし（全過去スタディ）
    } else if (initialPatientName) {
      setPatientName(initialPatientName);
      load(() => fetchStudiesOfNameWithoutId(initialPatientName));
    } else if (initialStudyUid) {
      search({ studyInstanceUid: initialStudyUid });
    }
    // コンテキストなし: 自動検索しない（ユーザーが検索条件を入力して実行する）
  }, [initialPatientId, initialPatientName, initialStudyUid, search, load]);

  const activePatient = patients.find((p) => p.patientKey === activeKey);
  // 「表示中」に出すタイル。全患者モードは全患者ぶん（色の点で誰のものか分かるようにする）。
  const openTiles = (global ? patients : activePatient ? [activePatient] : []).flatMap((p) =>
    p.tiles.map((tile) => ({ tile, pk: p.patientKey })),
  );

  return (
    <div style={hidden ? { ...tree, display: "none" } : tree} data-testid="left-panel">
      <div style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 8 }}>
        <input
          value={patientId}
          onChange={(e) => setPatientId(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && searchManual()}
          placeholder={t("field.patientId")}
          style={treeInput}
        />
        <input
          value={patientName}
          onChange={(e) => setPatientName(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && searchManual()}
          placeholder={t("field.patientName")}
          style={treeInput}
        />
        <button onClick={searchManual} style={searchBtn}>
          {t("common.search")}
        </button>
      </div>

      <details open style={listBox} data-testid="left-open-list">
        <summary style={listHead}>{t("viewer2d.leftPanel.open", { count: openTiles.length })}</summary>
        {openTiles.map(({ tile, pk }) => {
          const l = tileListLabel(tile);
          return (
            <div key={tile.id} style={listRow} data-testid="left-open-row">
              {global && <span aria-hidden="true" style={{ ...colorDot, background: patientColorOf(colors, pk).solid }} />}
              <span style={listText} title={l.text}>
                {l.concat && <span style={concatTag}>{t("viewer2d.leftPanel.concat")}</span>}{l.text}
              </span>
              <button
                type="button" style={listX} title={t("viewer2d.removeTile")}
                onClick={() => onRemoveTile(pk, tile.id)}
              >✕</button>
            </div>
          );
        })}
      </details>
      <label style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 12, color: "#33404d" }} title={t("viewer2d.leftPanel.thumbsHelp")}>
        <input type="checkbox" data-testid="series-thumbs-toggle" checked={thumbs} onChange={toggleThumbs} />
        {t("viewer2d.leftPanel.thumbs")}
      </label>
      <details open style={listBox} data-testid="left-picked-list">
        <summary style={listHead}>{t("viewer2d.leftPanel.picked", { count: picked.length })}</summary>
        {picked.map((p) => (
          <div key={p.series.seriesInstanceUid} style={listRow} data-testid="left-picked-row">
            <span style={listText} title={seriesShortLabel(p.series)}>{seriesShortLabel(p.series)}</span>
            <button
              type="button" style={listX} title={t("viewer2d.leftPanel.unpick")}
              onClick={() => togglePick(p.study, p.series)}
            >✕</button>
          </div>
        ))}
        {picked.length > 0 && (
          <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap", marginTop: 4 }}>
            <button
              type="button" data-testid="series-concat-open" style={searchBtn} disabled={picked.length < 2}
              title={picked.length < 2 ? t("openConcat.needTwo") : undefined}
              onClick={() => onOpenConcat(picked)}
            >{t("openConcat.menu", { count: picked.length })}</button>
            <button
              type="button" data-testid="series-phases-open" style={searchBtn} disabled={picked.length < 2}
              title={picked.length < 2 ? t("openConcat.needTwo") : undefined}
              onClick={() => onOpenPhases(picked)}
            >{t("openPhases.menu", { count: picked.length })}</button>
            <button type="button" onClick={() => setPicked([])}>{t("openConcat.clear")}</button>
          </div>
        )}
      </details>
      {error && <div style={{ color: "#b00020", fontSize: 12 }}>{error}</div>}
      {!error && studies === undefined && (
        <div style={{ fontSize: 12, color: "#888" }}>{t("viewer2d.searchPrompt")}</div>
      )}
      {!error && studies === null && (
        <div style={{ fontSize: 12, color: "#888" }}>{t("common.loading")}</div>
      )}
      {studies != null && studies.length === 0 && (
        <div style={{ fontSize: 12, color: "#888" }}>{t("common.noData")}</div>
      )}
      {studies != null &&
        studies.map((s) => (
          <StudyNode
            key={`${s.studyInstanceUid}:${treeVersion}`}
            study={s}
            tileOwner={tileOwner}
            thumbs={thumbs}
            viewerMode={viewerMode}
            dot={(() => {
              const pk = derivePatientKey(s);
              return colors.has(pk) ? patientColorOf(colors, pk) : undefined;
            })()}
            onRemoveTile={onRemoveTile}
            onAdd={onAdd}
            onOpenRange={onOpenRange}
            pickedUids={picked.map((p) => p.series.seriesInstanceUid)}
            onTogglePick={togglePick}
            autoOpen={s.studyInstanceUid === initialStudyUid}
          />
        ))}
    </div>
  );
}

// ── StudyNode ─────────────────────────────────────────────────

function StudyNode({
  study,
  tileOwner,
  thumbs,
  viewerMode,
  dot,
  onRemoveTile,
  onAdd,
  onOpenRange,
  pickedUids,
  onTogglePick,
  autoOpen = false,
}: {
  study: Study;
  tileOwner: Map<string, string>;
  /** シリーズ行にサムネイルを出すか。 */
  thumbs: boolean;
  viewerMode: "standalone" | "web";
  /** この患者が表示中ならその色（検索結果のどれが開いている患者かを色で示す）。 */
  dot?: PatientColor;
  onRemoveTile: (patientKey: string, tileId: string) => void;
  onAdd: (study: Study, series: Series) => void;
  onOpenRange: (study: Study, series: Series) => void;
  /** 連結して開くために選ばれているシリーズの UID（選んだ順）。 */
  pickedUids: string[];
  onTogglePick: (study: Study, series: Series) => void;
  autoOpen?: boolean;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(autoOpen);
  const [series, setSeries] = useState<Series[] | null>(null);
  // いま操作中のタイル（サムネイルの橙の枠）。
  const focusedTile = useSyncExternalStore(subscribeFocusedTile, getFocusedTile);

  // autoOpen の場合はマウント時にシリーズを自動ロード。
  useEffect(() => {
    if (autoOpen && series === null) {
      fetchSeries(study.studyInstanceUid)
        .then(setSeries)
        .catch(() => setSeries([]));
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next && !series) {
      fetchSeries(study.studyInstanceUid)
        .then(setSeries)
        .catch(() => setSeries([]));
    }
  };

  const patientLabel = study.patientName || study.patientId || "—";
  useDateFormat(); // 書式が変わったら描き直す
  const studyMeta = [study.studyDate ? formatDicomDate(study.studyDate) : "", study.studyDescription, study.modality]
    .filter(Boolean)
    .join(" · ");

  return (
    <div style={{ marginBottom: 2 }}>
      <div onClick={toggle} style={studyRow}>
        <span style={{ flex: "none", color: "#6b7785", fontSize: 11 }}>{open ? "▾" : "▸"}</span>
        {dot && <span aria-hidden="true" style={{ ...colorDot, background: dot.solid }} />}
        <div style={{ overflow: "hidden", minWidth: 0 }}>
          <div
            style={{
              fontWeight: 600,
              fontSize: 12,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {patientLabel}
          </div>
          <div
            style={{
              fontSize: 11,
              color: "#6b7785",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {studyMeta}
          </div>
        </div>
      </div>

      {open &&
        (series ?? []).map((se) => {
          const tileId = `${study.studyInstanceUid}|${se.seriesInstanceUid}`;
          const ownerKey = tileOwner.get(tileId);
          const loaded = ownerKey !== undefined;
          const seriesLabel = `#${se.seriesNumber ?? "?"} ${se.modality ?? ""} ${se.seriesDescription ?? ""}`.trim();

          return (
            <div
              key={se.seriesInstanceUid}
              style={{
                ...seriesRow,
                opacity: loaded ? 0.75 : 1,
                cursor: "grab",
              }}
              draggable
              onDragStart={(e) => {
                _dragPayload = { type: "series", study, series: se, label: seriesLabel };
                e.dataTransfer.effectAllowed = "move";
                setGhostImage(e, seriesLabel);
              }}
              onDragEnd={() => {
                _resetDragState();
              }}
            >
              {thumbs && (
                <SeriesThumb
                  mode={viewerMode}
                  studyUid={study.studyInstanceUid}
                  series={se}
                  loaded={loaded}
                  focused={focusedTile === tileId}
                />
              )}
              <input
                type="checkbox"
                data-testid="series-concat-pick"
                title={t("openConcat.pick")}
                checked={pickedUids.includes(se.seriesInstanceUid)}
                onChange={() => onTogglePick(study, se)}
                onClick={(e) => e.stopPropagation()}
                style={{ margin: "0 4px 0 0" }}
              />
              <span
                style={{
                  flex: 1,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                  fontSize: 12,
                  color: loaded ? "#0b5cad" : "#33404d",
                  cursor: !loaded ? "grab" : "default",
                }}
              >
                #{se.seriesNumber ?? "?"} {se.modality ?? ""} {se.seriesDescription ?? ""} (
                {se.numberOfInstances})
              </span>
              <button
                onClick={() => (ownerKey !== undefined ? onRemoveTile(ownerKey, tileId) : onAdd(study, se))}
                data-testid="series-toggle"
                style={{
                  ...addBtn,
                  ...(loaded
                    ? { color: "#0b5cad", border: "1px solid #b0cce8", background: "#eef4fc" }
                    : {}),
                }}
                title={loaded ? t("viewer2d.leftPanel.closeSeries") : "タイルに追加"}
              >
                {loaded ? "✓" : "＋"}
              </button>
              <button
                onClick={() => onOpenRange(study, se)}
                style={addBtn}
                data-testid="series-open-range"
                title={t("openRange.menu")}
              >
                ⋯
              </button>
            </div>
          );
        })}
    </div>
  );
}

// ── スタイル ──────────────────────────────────────────────────

const hangingNoticeBar: React.CSSProperties = {
  display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8,
  padding: "4px 10px", fontSize: 12, background: "#fff6d9", color: "#4a3b00", borderBottom: "1px solid #e8d48a",
};

const shell: React.CSSProperties = {
  position: "fixed",
  inset: 0,
  display: "flex",
  flexDirection: "column",
  fontFamily: "system-ui, sans-serif",
  background: "#eef1f4",
  color: "#1a1a1a",
};
const header: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 8,
  padding: "8px 12px",
  borderBottom: "1px solid #e6eaee",
  background: "#f7f9fb",
  flex: "none",
};
const hbtn: React.CSSProperties = {
  padding: "4px 12px",
  border: "1px solid #cdd5de",
  borderRadius: 6,
  background: "#fff",
  cursor: "pointer",
  fontSize: 13,
};
const body: React.CSSProperties = { flex: 1, display: "flex", minHeight: 0 };

// 左パネル
const tree: React.CSSProperties = {
  width: 280,
  flex: "none",
  borderRight: "1px solid #e6eaee",
  padding: 12,
  overflowY: "auto",
  background: "#fafbfc",
};
const listBox: React.CSSProperties = { marginBottom: 8, fontSize: 12 };
const listHead: React.CSSProperties = { cursor: "pointer", fontWeight: 600, color: "#33404d", marginBottom: 2 };
const listRow: React.CSSProperties = { display: "flex", alignItems: "center", gap: 4, padding: "1px 0" };
const listText: React.CSSProperties = {
  flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: "#33404d",
};
const listX: React.CSSProperties = {
  flex: "none", border: "none", background: "transparent", cursor: "pointer", color: "#8a98a6", fontSize: 12,
};
const concatTag: React.CSSProperties = {
  marginRight: 4, padding: "0 4px", borderRadius: 3, background: "#e3edf9", color: "#0b5cad", fontSize: 11,
};
const treeInput: React.CSSProperties = {
  padding: "5px 8px",
  border: "1px solid #cdd5de",
  borderRadius: 6,
  fontSize: 13,
  width: "100%",
  boxSizing: "border-box" as const,
};
const searchBtn: React.CSSProperties = {
  padding: "5px 10px",
  border: "1px solid #0b5cad",
  borderRadius: 6,
  background: "#0b5cad",
  color: "#fff",
  cursor: "pointer",
  fontSize: 12,
  width: "100%",
};
const studyRow: React.CSSProperties = {
  display: "flex",
  gap: 6,
  alignItems: "flex-start",
  padding: "5px 4px",
  cursor: "pointer",
  borderRadius: 4,
};
const seriesRow: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 6,
  padding: "3px 4px 3px 20px",
};
const addBtn: React.CSSProperties = {
  flex: "none",
  border: "1px solid #cdd5de",
  borderRadius: 5,
  background: "#fff",
  cursor: "pointer",
  fontSize: 12,
  padding: "1px 7px",
};

// 右エリア
const rightArea: React.CSSProperties = {
  flex: 1,
  display: "flex",
  flexDirection: "column",
  minWidth: 0,
  minHeight: 0,
};
const emptyMsg: React.CSSProperties = {
  flex: 1,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  color: "#8a98a6",
  fontSize: 14,
  padding: 24,
  textAlign: "center",
};

// 患者タブバー
const tabBar: React.CSSProperties = {
  display: "flex",
  alignItems: "stretch",
  padding: "6px 8px 0",
  background: "#f0f3f6",
  borderBottom: "2px solid #d7dde3",
  flex: "none",
  overflowX: "auto",
  gap: 2,
};
const tabItem: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  border: "1px solid #c8d0d8",
  borderBottom: "none",
  borderRadius: "6px 6px 0 0",
  background: "#e4e9ee",
  padding: "0 2px 0 10px",
  gap: 0,
  flexShrink: 0,
  maxWidth: 220,
};
const tabItemActive: React.CSSProperties = {
  background: "#fff",
  border: "1px solid #b0bcc8",
  borderBottom: "1px solid #fff",
  marginBottom: -2,
};
const tabLabel: React.CSSProperties = {
  flex: 1,
  border: "none",
  background: "transparent",
  cursor: "pointer",
  fontSize: 13,
  padding: "7px 0",
  textAlign: "left",
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
  minWidth: 60,
};
const tabClose: React.CSSProperties = {
  border: "none",
  background: "transparent",
  cursor: "pointer",
  fontSize: 14,
  padding: "4px 8px",
  color: "#8a98a6",
  flexShrink: 0,
  lineHeight: 1,
};

// タイルエリア
const tileArea: React.CSSProperties = {
  flex: 1,
  display: "flex",
  flexDirection: "column",
  minHeight: 0,
  background: "#eef1f4",
};
/** タイル枠の右クリックメニュー（画面座標に fixed 配置）。 */
const ctxMenuBox: React.CSSProperties = {
  position: "fixed",
  zIndex: 1000,
  background: "#fff",
  border: "1px solid #cfd8e0",
  borderRadius: 6,
  boxShadow: "0 4px 14px rgba(0,0,0,0.18)",
  padding: 4,
  minWidth: 190,
};
const ctxMenuItem: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 6,
  width: "100%",
  padding: "6px 10px",
  border: "none",
  background: "transparent",
  font: "inherit",
  fontSize: 13,
  color: "#22303c",
  textAlign: "left",
  cursor: "pointer",
  borderRadius: 4,
};
// 全患者モードのタイル枠の太さ。どのタイルも同じ太さにして、画像の大きさを揃える。
const PATIENT_BORDER_PX = 3;
const colorDot: React.CSSProperties = {
  display: "inline-block", width: 9, height: 9, borderRadius: "50%", flex: "none", marginRight: 5, verticalAlign: "middle",
};
const segGroup: React.CSSProperties = { display: "inline-flex", border: "1px solid #cdd5de", borderRadius: 6, overflow: "hidden", marginLeft: 8 };
const segBtn: React.CSSProperties = {
  padding: "3px 10px", border: "none", background: "#fff", color: "#33404d", fontSize: 12, cursor: "pointer",
};
const segBtnOn: React.CSSProperties = { background: "#0b5cad", color: "#fff", fontWeight: 600 };
const patientBadge: React.CSSProperties = {
  display: "inline-flex", alignItems: "center", justifyContent: "center", width: 16, height: 16, borderRadius: 4,
  fontSize: 10, fontWeight: 700, flex: "none", marginRight: 4, verticalAlign: "middle",
};
const patientNameText: React.CSSProperties = { fontWeight: 700, color: "#1a2530" };
const patientIdText: React.CSSProperties = { fontSize: 10, color: "#5a6672", marginLeft: 4 };
// 1 行固定（患者が増えても折り返さず横スクロール）。折り返すと高さが変わって画像タイルが縮む。
const legendBar: React.CSSProperties = {
  display: "flex", flexWrap: "nowrap", alignItems: "center", gap: 6, padding: "0 8px", height: 34, boxSizing: "border-box",
  overflowX: "auto", overflowY: "hidden", borderBottom: "1px solid #e1e7ee", background: "#fafbfc", flex: "none",
};
const legendLabel: React.CSSProperties = { fontSize: 11, color: "#6b7785", marginRight: 2, flex: "none", whiteSpace: "nowrap" };
const legendChip: React.CSSProperties = { display: "inline-flex", alignItems: "center", border: "2px solid", borderRadius: 6, overflow: "hidden", flex: "none" };
const legendChipMain: React.CSSProperties = {
  display: "inline-flex", alignItems: "center", gap: 2, padding: "2px 6px", border: "none", background: "transparent", cursor: "pointer", fontSize: 12,
};
const legendCount: React.CSSProperties = { fontSize: 10, color: "#5a6672", marginLeft: 6 };
const legendTarget: React.CSSProperties = { fontSize: 10, color: "#0b5cad", fontWeight: 600, marginLeft: 6 };
const legendClose: React.CSSProperties = { border: "none", background: "transparent", cursor: "pointer", padding: "2px 6px", color: "#6b7785", fontSize: 13 };
const tileBox: React.CSSProperties = {
  border: "1px solid #d7dde3",
  borderRadius: 8,
  background: "#fff",
  overflow: "hidden",
  display: "flex",
  flexDirection: "column",
  height: "100%",
  boxSizing: "border-box",
};
const tileHead: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 4,
  padding: "4px 6px",
  background: "#f2f5f8",
  borderBottom: "1px solid #e1e7ee",
  flex: "none",
  userSelect: "none",
};
const tileTitle: React.CSSProperties = {
  flex: 1,
  fontSize: 12,
  fontWeight: 600,
  color: "#33404d",
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
};
const xbtn: React.CSSProperties = {
  flex: "none",
  border: "1px solid #cdd5de",
  borderRadius: 5,
  background: "#fff",
  cursor: "pointer",
  fontSize: 13,
  lineHeight: 1,
  padding: "1px 6px",
};
// 折り返さない 1 行（溢れた分は OverflowRow の「⋯」へ）。折り返すと高さが変わって画像タイルが縮む。
const fusionBar: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  flexWrap: "nowrap",
  gap: 8,
  padding: "5px 10px",
  borderTop: "1px solid #e1e7ee",
  background: "#f0f5fb",
  flex: "none",
};
const fusionNumInput: React.CSSProperties = {
  width: 52,
  border: "1px solid #cdd5de",
  borderRadius: 3,
  fontSize: 11,
  padding: "1px 4px",
};
const restoreBar: React.CSSProperties = {
  display: "flex", alignItems: "center", gap: 4, padding: "2px 6px",
  fontSize: 10, color: "#2b6cb0", background: "#eef5fc", borderTop: "1px solid #d7e4f2",
};
const restoreStaleBar: React.CSSProperties = {
  ...restoreBar, color: "#8a5a00", background: "#fdf5e6", borderTop: "1px solid #f0dcb0",
};
const fusionAdjustRow: React.CSSProperties = {
  flexBasis: "100%",
  display: "flex",
  alignItems: "center",
  flexWrap: "wrap",
  gap: 4,
  paddingTop: 4,
  marginTop: 2,
  borderTop: "1px dashed #cdd9e6",
};
const fusionAdjustInput: React.CSSProperties = {
  width: 56,
  border: "1px solid #cdd5de",
  borderRadius: 3,
  fontSize: 11,
  padding: "1px 4px",
};
const fusionAutoBtn: React.CSSProperties = {
  fontSize: 11,
  padding: "1px 6px",
  borderRadius: 3,
  border: "1px solid #c0c8d4",
  background: "#f5f7fa",
  color: "#5a6672",
  cursor: "pointer",
  lineHeight: 1.4,
};
const fusionRemoveBtn: React.CSSProperties = {
  flex: "none",
  border: "1px solid #cdd5de",
  borderRadius: 5,
  background: "#fff",
  cursor: "pointer",
  fontSize: 13,
  lineHeight: 1,
  padding: "1px 6px",
  marginLeft: "auto",
};
