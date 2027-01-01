/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 3D Viewer ウィンドウ。描画・操作は **pure VTK.js**（`viewer/vtkVolumeView.ts`）。
 *
 * ボリューム構築は Cornerstone 共通の `buildMprVolume`（CT ガントリチルト補正込み）を流用し、その
 * `vtkImageData` を pure vtk の `vtkGenericRenderWindow` へ横取りして渡す（設計 `fw/3d-viewer-design.md`）。
 * これにより cornerstone VOLUME_3D の制約（blend no-op / clipping-plane CONTEXT_LOST / オフスクリーン
 * interactor でウィジェット操作不可 / 回転後 worldToCanvas 不正確）を回避し、**ドラッグ可能なクリップ箱**・
 * 真の MIP/MinIP・座標整合を得る。2D/MPR/Slicer は現状維持。
 */
import { resolveSchemeFor } from "../viewer/orientationSchemeIo";
import { openVirtualEndo } from "../virtualendo/virtualEndoCtx";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  fetchSeries,
  fetchInstances,
  fetchSeriesLayout,
  prefetchSeries,
  type AppStatus,
  type Study,
  type Series,
  type Instance,
  type LutData,
  type SeriesLayoutDto,
} from "../api";
import { ensureCornerstoneInitialized } from "../viewer/cornerstoneSetup";
import {
  findExceeding3dTextureDim,
  getAppliedVolumeMaxMb,
  getMax3dTextureSize,
  isCacheSizeExceeded,
} from "../viewer/volumeMemory";
import { confirmVolumeMemory } from "../viewer/volumeMemoryGuard";
import { rangedStackIds } from "../viewer/rangedStack";
import type { ZRange } from "../viewer/virtualLayout";
import type { PhaseInfo } from "../viewer/temporalConcat";
import { MIN_SLAB_MM, finestVoxelMm, tooFineForVolumeRendering } from "../viewer/volumeScale";
import { useDeviceClass } from "../mobile/useDeviceClass";
import { Centerline3D } from "../viewer/centerline";
import { imageIdForInstance, imageIdForCell, frameNumberOfImageId, sopFromImageId } from "../viewer/imageId";
import { cache, metaData, volumeLoader } from "@cornerstonejs/core";
import { buildMprVolume } from "../viewer/mpr";
import { SliceDuplicatesError, sopGridIndexMap, volumeDepthNote, type VolumeDepthNote } from "../viewer/depthVolume";
import { VolumeDepthChip } from "../viewer/VolumeDepthChip";
import { loadRenderEnvSummary } from "../viewer/renderEnvReport";
import { parseRenderQuality, type RenderKind, type RenderQuality } from "../viewer/renderEnv";
import { installDebugApi, publishLut3dProbe, publishRender3dStats, publishViewer3dVolume, publishViewer3dControl } from "../viewer/debugApi";
import { requestOpenSettings } from "../settings/settingsOpenEvents";
import {
  createVtkVolumeView,
  vtkImageDataFromVolume,
  isWebGLContextUnavailable,
  type VtkVolumeView,
  type VtkCinematicParams,
  type VtkRenderMode,
} from "../viewer/vtkVolumeView";
import { isSetPreset, presetLabel, wlPresetsForModality } from "../viewer2d/wlPresets";
import { useWlPresets } from "../viewer2d/wlPresetStore";
import { presetsForModality } from "../viewer/transferFunction";
import { Preset3dDialog } from "./Preset3dDialog";
import { executePreset3dCommand } from "./preset3dCommands";
import { usePresets3d } from "./preset3dStore";
import { arrangePresets3d, type Preset3d } from "./preset3d";
import { LutDialog } from "../viewer/LutDialog";
import type { LutContext } from "../viewer/lutContext";
import { createLutRoiSource3d } from "./lutRoiHistogram3d";
import { paletteFromLut, type UserLut } from "../viewer/lutProfile";
import { volumeHistogram } from "../viewer/volumeRender";
import { SceneObjectPanel } from "./SceneObjectPanel";
import { Viewer3DCutOverlay } from "./Viewer3DCutOverlay";
import { Viewer3DMeasureOverlay } from "./Viewer3DMeasureOverlay";
import { Viewer3DPointOverlay } from "./Viewer3DPointOverlay";
import { RefPointSection } from "./RefPointSection";
import { FusionBar } from "../mpr/FusionBar";
import { useMprFusion } from "../mpr/useMprFusion";
import { useRefPoints } from "./useRefPoints";
import { ClipBoxPanel } from "./ClipBoxPanel";
import { useSavedBoxes } from "./useSavedBoxes";
import { ResampleDialog } from "../viewer2d/ResampleDialog";
import type { PatientBox } from "../viewer/patientBox";
import type { PointContext } from "../viewer/pointBridge";
import { derivePatientKey } from "../viewer/patientKey";
import { Viewer3DCinematicOverlay } from "./Viewer3DCinematicOverlay";
import { CenterlineDialog } from "./CenterlineDialog";
import { MeshRepairDialog } from "./MeshRepairDialog";
import { MeshQualityDialog } from "./MeshQualityDialog";
import { executeMeshQualityCommand, type MeshQualityDeps } from "./meshQualityCommands";
import { runMeshQualityInWorker } from "../viewer/meshQualityClient";
import { ColorLegend } from "./ColorLegend";
import { legendUnit } from "./legendUnit";
import { scaleHistogram, scaleScalars } from "../viewer/volumeCalibration";
import { parseInitialWindowMode, resolveInitialWindow, seriesTagWindow, type InitialWindowMode } from "../viewer/autoWindow";
import { fmtValue } from "../viewer/valueScaleBar";
import { volumePaddingRange } from "../viewer/pixelCalibration";
import { windowSourceLabelKey, type WindowOrigin, type WindowSourceState } from "../viewer/windowSource";
import { seriesToneOf } from "../viewer/seriesTone";
import { voiLutDomain, type ToneRender } from "../viewer/toneCurve";
import { resolveValueUnit } from "../viewer/pixelCalibration";
import { Viewer3DMenuBar } from "./Viewer3DMenuBar";
import { CinematicSettingsDialog } from "./CinematicSettingsDialog";
import { SmoothingDialog } from "./SmoothingDialog";
import { SlabPanel } from "./SlabPanel";
import { RepresentationStateDialog } from "./RepresentationStateDialog";
import { ViewInfoOverlay } from "./ViewInfoOverlay";
import { encodeFramesMp4, fetchLutData } from "../api";
import { downloadBytes } from "../viewer/xaFrameExport";
import { createVolumeCut, cutVolumeByRoi, useVolumeCutState, Viewer3DVolumeCutPanel, volumeCuttable } from "./Viewer3DVolumeCutPanel";
import type { VolumeCutController } from "./volumeCutController";
import { isBoneOp } from "./volumeCutSet";
import { PhaseDirector, type PhaseBlockers } from "../viewer/phaseDirector";
import { clampPhase, gridDiff, phaseAvailability, phaseHoldPlan, phaseList, phaseVolumeId, type PhaseSource, type PhaseUnavailable } from "../viewer/phaseVolumes";
import { regVolumeFromGeom, registerPhase } from "./phaseRegister";
import type { PhaseRegState } from "./Viewer3DPhaseBar";
import { Viewer3DPhaseBar } from "./Viewer3DPhaseBar";
import { clearUndo } from "./undoStore";
import type { BuildVolumeResult } from "../viewer/mpr";
import { createBoneRemoval, useBoneRemovalState, Viewer3DBoneRemovalPanel, type BoneClick } from "./Viewer3DBoneRemovalPanel";
import { Viewer3DBoneClickOverlay } from "./Viewer3DBoneClickOverlay";
import type { BoneRemovalController } from "./boneRemovalController";
import { executeVolumeCutCommand } from "./volumeCutCommands";
import { executeShadingCommand } from "./shadingPresetCommands";
import { executeSmoothingCommand } from "./smoothingCommands";
import { clipBoxState, executeClipBoxCommand } from "./clipBoxCommand";
import { ThresholdSurfaceDialog } from "./ThresholdSurfaceDialog";
import {
  abortSurfaceCreation,
  createThresholdSurfaces,
  executeThresholdSurfaceCommand,
  type CreateDeps,
  type SurfaceSource,
} from "./thresholdSurfaceCommands";
import { runSurfaceInWorker } from "../viewer/thresholdSurfaceClient";
import { defaultThresholds, surfaceFits } from "../viewer/thresholdSurface";
import { extractCinematicPresets, extractDefaultPresetId } from "../viewer/cinematicPresetStore";

/** 設定キー: 組み込みの VR プリセットで陰影も切り替えるか（"off" のときだけ切り替えない）。 */
const PRESET_SHADING_KEY = "viewer3d.presetShading";
import { clampPresetToRange, presetLook } from "../viewer/cinematicPreset";
import { setCinematicLook } from "../viewer/cinematicLook";
import { desktop } from "../desktopBridge";
import { addMeshObject, getCenterlinePoints, getObjectPolyData, attachSceneRenderer, setLinesProjection, removeObject as removeSceneObject, resetScene, setClipContext, updateClip, setOrthoSlice, setVolumeDepth, setPluginClipPlanes, setSurfaceValueSource, addCenterlineObject, voxelDerivedCounts, discardVoxelDerived } from "./scene3d";
import { getLabelColoring, getLabelColoringStatus, getSceneObjects, setLabelColoring } from "./scene3dStore";
import { executeLabelColoringCommand, labelColoringSnapshot, type LabelColoringDeps } from "./labelColoringCommand";
import { LabelColoringSection } from "./LabelColoringSection";
import { SurfaceModeHint } from "./SurfaceModeHint";
import { CutSegConfirmDialog } from "./CutSegConfirmDialog";
import { saveCutSeg } from "./cutSegExport";
import type { CutSegContext } from "./Viewer3DCutSegSection";
import { applyPluginSurfaces } from "./pluginSurfaceScene";
import { applyPluginLines } from "./pluginLinesScene";
import { subscribePluginLines } from "./pluginLinesStore";
import { subscribePluginSurfaces } from "./pluginSurfaceStore";
import { dropMeasure3dSeries, setRoi3dContext } from "../viewer/roiLedger";
import { startUnloadFlush } from "../viewer/unloadFlush";
import { setMeasureView } from "./measureStore";
import { forgetMeasureSync, hydrateMeasuresForSeries, startMeasureAutosave } from "../viewer/roiMeasureSync";
import { geomFromImageData, type VolumeGeom } from "../viewer/labelVolume";
import { useI18n } from "../i18n/i18n";
import { fetchSettings, saveSettings } from "../settings/settingsApi";
import { hexToRgb01 } from "../viewer/hexColor";
import { VIEWER3D_CTX_KEY, parseViewer3dCtx, shouldApplyPluginView, subscribeViewer3dContext, viewer3dCalChanged, viewer3dCtxChanged, type Viewer3DPluginView, type Viewer3DCal } from "./viewer3dCtx";
import { cameraFromView, validateClipPlanes } from "../viewer/viewer3dCamera";
import { concatFailureMessage, resolveConcatStack } from "../viewer/concatVolume";
import { buildConcatResampledVolume, ConcatResampleError, concatResampleErrorMessage, confirmConcatResampleMemory } from "../viewer/concatResample";
import { concatTileId, type ConcatOpened } from "../viewer/virtualLayout";
import { ManualSpacingBanner } from "../viewer/ManualSpacingBanner";
import { refuseVideoSeries, VolumeRefusedError } from "../viewer/volumeSpacingGate";

interface Viewer3DContext {
  /** 時間連結タイルの時相の元シリーズとして起動したとき。 */
  phase?: PhaseInfo;
  /** 時間連結の全時相（3D 窓の中で時相を切り替えるための元。各シリーズが 1 時相）。`phase` と一緒に渡る。 */
  phaseParts?: { study: Study; series: Series; label: string }[];
  study: Study;
  series?: Series;
  /** 起動元 2D Viewer タイルで表示中だったチャンネルインデックス（無ければ 0）。 */
  c?: number;
  /** 起動元 2D Viewer タイルで表示中だったタイムフレームインデックス（無ければ 0）。 */
  t?: number;
  /** 範囲つきで開いたタイルから起動したとき、ボリュームをこの範囲だけで組む。 */
  range?: ZRange;
  /** 連結して開いたタイルから起動したとき。選んだシリーズから連結を作り直してボリュームにする。 */
  concat?: { parts: ConcatOpened["parts"]; labels: string[] };
  /** プラグインが指定する視点・クリップ面。読み直し（再読込）の判定には使わない。 */
  pluginView?: Viewer3DPluginView;
  /** 2D で掛けている校正。ボリュームの値をこの単位へ換算する。 */
  cal?: Viewer3DCal;
  /** 校正の出所（"launch"＝利用者が開き直した→すぐ反映、"sync"＝開いたまま変わった→帯）。 */
  calOrigin?: "launch" | "sync";
  /** 2D で利用者が調整した窓（校正値の空間）。初期窓に使う。窓だけの違いでは読み直さない。 */
  win?: { center: number; width: number; source?: WindowOrigin };
  ts: number;
}

type Phase = "idle" | "loading" | "ready" | "error" | "unsupported";

/** レイアウトから (c,t) 固定の単一 Z スタック imageIds を取り出す（z 昇順）。 */
function imageIdsForCT(
  layout: SeriesLayoutDto,
  mode: "standalone" | "web",
  c: number,
  t: number,
  studyUid: string,
  seriesUid: string,
): string[] {
  return layout.cells
    .filter((cell) => cell.c === c && cell.t === t)
    .slice()
    .sort((a, b) => a.z - b.z)
    .map((cell) => imageIdForCell(mode, cell.sopInstanceUid, cell.frame, studyUid, seriesUid));
}

/** MCP の `set_3d_render_mode` が受けるモード（Ortho・Slab は位置の指定が要るので受けない）。 */
const RENDER_MODE_FROM_MCP: Record<string, VtkRenderMode | undefined> = { vr: "VR", mip: "MIP", minip: "MINIP", surface: "SURFACE" };
const MODES: VtkRenderMode[] = ["VR", "MIP", "MINIP", "ORTHO", "SLAB", "SURFACE"];


/** しきい値サーフェスの入力（画素・幾何・単位・値域）と、シーンへの足し先。ダイアログと MCP で共用。 */
function surfaceDepsFor(view: VtkVolumeView | null, unit: string): CreateDeps & { listObjects: typeof getSceneObjects; removeObject: (id: string) => void } {
  const getSource = (): SurfaceSource | null => {
    const image = view?.getSceneParts().imageData;
    const sc = image?.getPointData?.()?.getScalars?.();
    const data = sc?.getData?.();
    const geom = image ? geomFromImageData(image) : null;
    if (!data || !geom || !ArrayBuffer.isView(data)) return null;
    const range = sc.getRange() as [number, number];
    return { data: data as unknown as SurfaceSource["data"], geom, unit, range: [range[0], range[1]] };
  };
  return {
    getSource,
    runner: runSurfaceInWorker,
    budgetMb: getAppliedVolumeMaxMb(),
    addMesh: (pd, o) => addMeshObject(pd, o),
    listObjects: getSceneObjects,
    removeObject: removeSceneObject,
  };
}

const meshQualityDeps: MeshQualityDeps = {
  listObjects: getSceneObjects,
  getPolyData: getObjectPolyData,
  addMesh: (pd, o) => addMeshObject(pd, o),
  runner: runMeshQualityInWorker,
};

export function Viewer3DScreen({ status }: { status: AppStatus | null }) {
  const isDemo = status?.demo === true;
  const { t } = useI18n();
  const presets = useWlPresets();
  const vpRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<VtkVolumeView | null>(null);
  const startedRef = useRef(false);
  const wlDefaultRef = useRef<{ center: number; width: number }>({ center: 40, width: 400 });
  // いまの窓の出自と、「既定」へ戻したときの出自（viewer/windowSource.ts）。
  const wlDefaultSourceRef = useRef<WindowSourceState>({ origin: "computed" });
  const [wlSource, setWlSource] = useState<WindowSourceState>({ origin: "computed" });
  // 画像が指定する階調（SIGMOID・VOI LUT）。札に出す。
  const [toneName, setToneName] = useState<"SIGMOID" | "VOI LUT" | null>(null);

  const [phase, setPhase] = useState<Phase>("idle");
  const [message, setMessage] = useState<string>("");
  const [title, setTitle] = useState<string>("");
  const [tilt, setTilt] = useState<number | null>(null);
  // 時相の切替（ページを読み直さず、画素だけを入れ替える）。時相が 2 つ以上あって使えるときだけ director がある。
  const [phaseDir, setPhaseDir] = useState<PhaseDirector | null>(null);
  const [phaseSources, setPhaseSources] = useState<PhaseSource[]>([]);
  const [phaseUnavailable, setPhaseUnavailable] = useState<PhaseUnavailable | null>(null);
  // 位置の情報が先頭の時相と違う時相の、位置合わせの進み具合と結果（時相の番号 → 結果）。
  const [phaseReg, setPhaseReg] = useState<PhaseRegState>({ running: null, fraction: 0, results: {} });
  const phaseDirRef = useRef<PhaseDirector | null>(null);
  phaseDirRef.current = phaseDir;
  const phaseSourcesRef = useRef<PhaseSource[]>([]);
  phaseSourcesRef.current = phaseSources;
  const [phaseFps, setPhaseFps] = useState(10);
  // 体積のスライス順の SOP → k（2D の ROI を描かれている画像に合わせて載せる）と、間隔が不均一なときの各間隔。
  const [sopToK, setSopToK] = useState<Map<string, number> | undefined>(undefined);
  /** 体積の元画像の Frame of Reference UID（格子の違う SEG を当てる条件）。 */
  const [imageForUid, setImageForUid] = useState<string | null>(null);
  const [depthNote, setDepthNote] = useState<VolumeDepthNote | null>(null);
  // 描画の種別（ソフトウェア描画のときだけヘッダに印を出す。fw/render-environment-design.md）。
  const [renderKind, setRenderKind] = useState<RenderKind | null>(null);
  // 設定「3D の画質」（シネマティックの操作中の縮小にも効く。full は常に全解像度）。
  const [renderQuality, setRenderQuality] = useState<RenderQuality>("auto");
  const [gpuMemoryMb, setGpuMemoryMb] = useState<number | null>(null);
  useEffect(() => {
    let alive = true;
    void loadRenderEnvSummary().then((v) => {
      if (alive) setRenderKind(v.kind);
    });
    return () => {
      alive = false;
    };
  }, []);
  // automator 用: このウィンドウでも window.__graphyDebug を用意し、3D の描画の実測を読めるようにする（dev ビルドのみ）。
  useEffect(() => {
    installDebugApi();
    publishRender3dStats(() => viewRef.current?.getRenderStats() ?? null);
    publishViewer3dVolume(() => {
      const image = viewRef.current?.getSceneParts().imageData;
      const src = vtkImageDataFromVolume(volIdRef.current);
      if (!image || !src) return null;
      return {
        dims: [...image.getDimensions()],
        spacing: [...image.getSpacing()],
        origin: [...image.getOrigin()],
        direction: [...image.getDirection()],
        data: image.getPointData().getScalars().getData(),
        cache: src.getPointData().getScalars().getData(),
      };
    });
    publishLut3dProbe(() => {
      const v = viewRef.current;
      return v ? { rgba: Array.from(v.getLut256()), range: v.getScalarRange(), window: { center: v.getState().center, width: v.getState().width }, cine: v.getCinematic() } : null;
    });
    // 視点・クリップ面を読み書きする口（dev のみ。視点の検査用。画面の挙動は変えない）。
    publishViewer3dControl({
      setShading: (on) => {
        const v = viewRef.current;
        if (v) v.setCinematic({ ...v.getCinematic(), enabled: on });
      },
      setCropExtent: (extent) => viewRef.current?.setCropExtentForTest(extent),
      setHandlePlanes: (planes) => viewRef.current?.setHandlePlanesForTest(planes),
      getCropExtent: () => viewRef.current?.getPickState().clipExtent ?? null,
      getState: () => {
        const v = viewRef.current;
        if (!v) throw new Error("3D is not ready");
        const st = v.getState();
        const d = [st.focalPoint[0] - st.position[0], st.focalPoint[1] - st.position[1], st.focalPoint[2] - st.position[2]];
        const n = Math.hypot(d[0], d[1], d[2]) || 1;
        return {
          position: st.position,
          focalPoint: st.focalPoint,
          viewUp: st.viewUp,
          parallelScale: st.parallelScale,
          direction: [d[0] / n, d[1] / n, d[2] / n],
          clipPlanes: v.getClipPlanes(),
        };
      },
      applyCamera: (req) => {
        const v = viewRef.current;
        return v ? v.applyCamera(req) : { ok: false, reason: "3D is not ready" };
      },
      setClipPlanes: (planes) => {
        const v = viewRef.current;
        return v ? v.setClipPlanes(planes) : { ok: false, reason: "3D is not ready" };
      },
      render: () => viewRef.current?.render(),
      addCenterline: (points) => {
        const cl = new Centerline3D();
        for (const pt of points) cl.addControlPoint(pt);
        return addCenterlineObject(cl, { name: "Test path" });
      },
      getVolumeVisible: () => {
        const a = viewRef.current?.getSceneParts().volumeActor;
        return a?.getVisibility ? !!a.getVisibility() : null;
      },
      getSmoothing: () => viewRef.current?.getSmoothing() ?? { sigmaMm: 0, computing: false, progress: 0 },
      getMapperInputStats: (extent) => viewRef.current?.getMapperInputStats(extent) ?? null,
      setSmoothing: (sigmaMm) => viewRef.current?.setSmoothing(sigmaMm) ?? false,
    });
    return () => {
      publishRender3dStats(null);
      publishViewer3dVolume(null);
      publishLut3dProbe(null);
      publishViewer3dControl(null);
    };
  }, []);
  const [mode, setMode] = useState<VtkRenderMode>("VR");
  const [orthoPos, setOrthoPos] = useState<{ x: number; y: number; z: number }>({ x: 0.5, y: 0.5, z: 0.5 });
  const [lutName, setLutName] = useState<string | null>(null);
  // 自作 LUT（色帯＋不透明度）を当てているときの名前。組み込み LUT の lutName とは別に持つ。
  const [userLutName, setUserLutName] = useState<string | null>(null);
  // VR プリセットを編集した（LUT 設定で色・不透明度を変えた）か。選択欄に「編集済み」と出す。
  const [presetEdited, setPresetEdited] = useState(false);
  const [clipOn, setClipOn] = useState(false);
  const [lutOpen, setLutOpen] = useState<false | "presets" | "advanced">(false);
  const [cinematicOpen, setCinematicOpen] = useState(false);
  const [smoothingOpen, setSmoothingOpen] = useState(false);
  const [surfaceOpen, setSurfaceOpen] = useState(false);
  // プラグインが指定した視点・クリップ面（札・［指定に戻す］・クリップ面の一覧）。
  const [pluginView, setPluginView] = useState<{
    view: Viewer3DPluginView;
    /** 適用のあとに利用者が視点を動かした（向きスナップ・Reset View・マウス操作）。 */
    away: boolean;
    /** 検証で拒否された理由（拒否したときは何も変えていない）。 */
    error: string | null;
    /** クリップ面ごとの ON/OFF。 */
    clipEnabled: boolean[];
  } | null>(null);
  const appliedSeqRef = useRef<number | null>(null);
  const modeRef = useRef<VtkRenderMode>("VR");
  const phaseRef = useRef<Phase>("idle");
  const applyingRef = useRef(false);
  const appliedCamRef = useRef<{ position: number[]; viewUp: number[] } | null>(null);
  const applyPluginViewRef = useRef<(pv: Viewer3DPluginView) => void>(() => undefined);
  const pluginViewRef = useRef<typeof pluginView>(null);
  // 狭幅・タッチ端末では固定幅 240px の右パネルをドロワーに落とす（fw/mobile-ui-design.md §4.2）。
  // 判定は端末クラス。手動でデスクトップ UI を選んでいれば従来どおり常設パネルのまま。
  const { uiMode } = useDeviceClass();
  const narrow = uiMode === "mobile";
  const [panelOpen, setPanelOpen] = useState(false);
  const [reprOpen, setReprOpen] = useState(false);
  const [rotateMode, setRotateMode] = useState<"camera" | "actor">("camera");
  // 組み込みの VR プリセットを選んだとき、陰影（Cinematic の 5 項目）もプリセットに合わせるか。既定は合わせる（設定 `viewer3d.presetShading`）。
  const [presetShading, setPresetShading] = useState(true);
  const presetShadingRef = useRef(true);
  const [presetName, setPresetName] = useState<string>("none");
  const modalityRef = useRef<string | null>(null);
  // 自作の 3D プリセット。選択欄の値は `user:<id>`。
  const presets3d = usePresets3d();
  const [preset3dDialog, setPreset3dDialog] = useState<"save" | "manage" | null>(null);
  const [preset3dNote, setPreset3dNote] = useState("");
  /** 自作を当てる前の陰影。自作から離れるときに戻す（組み込みが当て直さない項目に、自作の値を残さないため）。 */
  const cineBeforeUserRef = useRef<VtkCinematicParams | null>(null);
  const onPresetRef = useRef<(value: string, loaded?: Preset3d) => boolean>(() => false);
  const onModeRef = useRef<(next: VtkRenderMode) => void>(() => {});
  // 派生シリーズ保存（CPR/ストレート化）用の study/series 識別子。
  const seriesRef = useRef<{ studyUid: string; seriesUid: string; seriesDesc: string; c: number; t: number } | null>(null);
  const launchStudyRef = useRef<Study | null>(null);
  const cropSourceRef = useRef<{ study: Study; series: Series; mode: "standalone" | "web"; c: number; t: number } | null>(null);
  const [cropSave, setCropSave] = useState<(NonNullable<typeof cropSourceRef.current> & { instances: Instance[]; box: PatientBox }) | null>(null);
  /** DICOM SEG の保存・適用に使う元シリーズの参照。連結の体積・格子を作り直した体積では無い。 */
  const sr0 = seriesRef.current;
  const segCtx: CutSegContext | undefined = sr0 && sopToK ? { studyUid: sr0.studyUid, seriesUid: sr0.seriesUid, c: sr0.c, t: sr0.t, sopToK, frameOfReferenceUid: imageForUid } : undefined;
  const segCtxRef = useRef<CutSegContext | undefined>(undefined);
  segCtxRef.current = segCtx;
  /** 3D 定規の保存を担う同期（患者・シリーズ・解除）。シーンを破棄する前に {@link releaseMeasures} で閉じる。 */
  const measureSyncRef = useRef<{ pk: string; seriesUid: string; stop: () => void } | null>(null);
  /**
   * 定規の保存を流し切って手放す。**`resetScene`（定規を台帳から外す）より前に呼ぶ**——先に外すと
   * 保留中の保存が「全部消えた」と読んで墓標を立てる。
   */
  /** 開く途中の同期を追い越したら、その同期は始めない。 */
  const measureTokenRef = useRef(0);
  const releaseMeasures = useCallback(() => {
    measureTokenRef.current++;
    setMeasureView(null);
    const m = measureSyncRef.current;
    if (!m) return;
    measureSyncRef.current = null;
    m.stop();
    forgetMeasureSync(m.pk, m.seriesUid);
    dropMeasure3dSeries(m.seriesUid);
  }, []);
  /** そのシリーズの定規を読み、保存と他の窓との共有を始める（前のシリーズは手放す）。 */
  const openMeasures = useCallback(async (study: Study, seriesUid: string) => {
    releaseMeasures();
    const pk = derivePatientKey(study);
    setRoi3dContext({ studyUid: study.studyInstanceUid, seriesUid, patientKey: pk });
    setMeasureView({ seriesUid, t: null });
    const token = measureTokenRef.current;
    await hydrateMeasuresForSeries(pk, seriesUid);
    if (token !== measureTokenRef.current) return;
    measureSyncRef.current = { pk, seriesUid, stop: startMeasureAutosave(pk) };
  }, [releaseMeasures]);
  useEffect(() => startUnloadFlush(), []);
  // 起動時に読んだコンテキスト。別シリーズ/C/T で 2D から再起動されたかの判定に使う。
  const ctxRef = useRef<Viewer3DContext | null>(null);
  const [volumeId, setVolumeId] = useState<string>("");
  // 2D で重ねているシリーズ。直交断面（Ortho）の 3 面にだけ重ねる。
  const fusion = useMprFusion(volumeId || null, status?.mode === "standalone" ? "standalone" : "web");
  // 表示ボリュームの実空間幾何（mesh→ROI ボクセル化の対象）。
  const [sceneGeom, setSceneGeom] = useState<VolumeGeom | null>(null);
  // 3D Cut（lasso）対象 ROI の id（null=カット非アクティブ）。
  const [cutTargetId, setCutTargetId] = useState<string | null>(null);
  // ボリューム本体の投げ縄切り取り。
  const [volumeCut, setVolumeCut] = useState<VolumeCutController | null>(null);
  // 外部の AI から切り取りの SEG 保存が要求されたときの確認（利用者が［保存］を押したときだけ保存する）。
  const [segConfirm, setSegConfirm] = useState<{ reqId: string; cuts: number; ml: number; busy: boolean } | null>(null);
  const segConfirmRef = useRef(segConfirm);
  segConfirmRef.current = segConfirm;
  const volumeCutRef = useRef<VolumeCutController | null>(null);
  const [volumeCutOn, setVolumeCutOn] = useState(false);
  const volumeCutState = useVolumeCutState(volumeCut);
  // 骨を除く（CT）。クリックのモードはほかのクリックを使う操作と排他。
  const [boneRemoval, setBoneRemoval] = useState<BoneRemovalController | null>(null);
  const [boneClick, setBoneClick] = useState<BoneClick | null>(null);
  const endBoneClick = useCallback(() => setBoneClick(null), []);
  const boneRemoved = !!volumeCut && volumeCut.getOps().some(isBoneOp);
  // 直交断面・スラブへ切り替えたらクリックのモードを終える。
  useEffect(() => {
    if (!volumeCuttable(mode)) setBoneClick(null);
  }, [mode]);
  // 切り取りの実行・取消・適用で元の画素が変わったら、平滑化したコピーを作り直す（切った所が表示に反映されるように）。
  const cutVersion = volumeCutState?.version ?? 0;
  useEffect(() => {
    viewRef.current?.refreshSmoothing();
  }, [cutVersion]);
  // 3D 計測（ルーラー）モード。
  const [measureMode, setMeasureMode] = useState(false);
  // 目印（2D の点の ROI）。座標系が分からない・連結ボリュームでは文脈を持たない。
  const [pointMode, setPointMode] = useState(false);
  const [pointCtx, setPointCtx] = useState<PointContext | null>(null);
  const refPoints = useRefPoints(pointCtx);
  const savedBoxes = useSavedBoxes(pointCtx);
  // 向きスナップの「反対側から」トグル（全モード共通）。
  const [snapFlip, setSnapFlip] = useState(false);
  // 中心線解析ダイアログ対象（ROI/メッシュ）。
  const [analyzeTarget, setAnalyzeTarget] = useState<{ id: string; name: string } | null>(null);
  // メッシュ修復ダイアログ対象。
  const [repairTarget, setRepairTarget] = useState<{ id: string; name: string } | null>(null);
  const [qualityTarget, setQualityTarget] = useState<string | null>(null);
  // カラーレジェンド overlay 表示。
  const [legendOn, setLegendOn] = useState(false);
  // 凡例の単位（3D のボリュームの実際の単位）。ボリュームを作ったあとに決める。
  const [legendUnitText, setLegendUnitText] = useState("");
  const legendUnitRef = useRef("");
  legendUnitRef.current = legendUnitText;
  // 2D の校正を掛けて開いたときの単位（空なら校正なし）と係数。ヒストグラム（キャッシュはモダリティ値）の換算に使う。
  const [calNote, setCalNote] = useState("");
  const calScaleRef = useRef(1);
  // 開いたあとに 2D の校正が変わったときの扱い（画素だけを換算し直す。置いた計測・メッシュ・視点は消さない）。
  const appliedCalRef = useRef<Viewer3DCal | undefined>(undefined);
  const calSyncableRef = useRef(false); // 再サンプル（連結）は元の画素を作り直せないので、帯だけ出して「開き直すと反映」にする
  const baseLegendUnitRef = useRef("");
  const volIdRef = useRef("");
  const [pendingCal, setPendingCal] = useState<{ cal: Viewer3DCal | undefined; canApply: boolean } | null>(null);
  const [calBusy, setCalBusy] = useState(false);
  const [calMsg, setCalMsg] = useState("");
  // Cinematic v2（パストレース）オーバーレイ表示。
  const [pathTraceOn, setPathTraceOn] = useState(false);
  const pathTraceOnRef = useRef(false);
  pathTraceOnRef.current = pathTraceOn;
  // パストレースは VR のボリューム描画の置き換え。VR 以外のモード（MIP・MinIP・Ortho・Slab）に切り替えたら Off にして、
  // 選んだモードの表示に戻す（モード変更の経路が複数あるので、ここで一括して受ける）。VR に戻っても Off のまま（重い GPU 処理を黙って再開しない）。
  useEffect(() => {
    if (mode !== "VR") setPathTraceOn(false);
  }, [mode]);

  // カット/計測は排他（同時にオーバーレイがクリックを奪い合わないように）。
  const startCut = useCallback((id: string) => {
    setBoneClick(null);
    setPointMode(false);
    setMeasureMode(false);
    setVolumeCutOn(false);
    setCutTargetId(id);
  }, []);
  // ROI の内側／外側でボリュームを切る（ROI の格子を表示の格子に引き直してから切る）。
  const cutByRoi = useCallback((id: string, how: "inside" | "outside") => cutVolumeByRoi(volumeCutRef.current, id, how), []);
  const togglePoint = useCallback(() => {
    setBoneClick(null);
    setCutTargetId(null);
    setMeasureMode(false);
    setVolumeCutOn(false);
    setPointMode((v) => !v);
  }, []);
  const toggleMeasure = useCallback(() => {
    setBoneClick(null);
    setPointMode(false);
    setCutTargetId(null);
    setVolumeCutOn(false);
    setMeasureMode((v) => !v);
  }, []);
  // 中心線を、Virtual endoscopy ウィンドウへ経路として渡して開く（内視鏡はそちらで行う）。
  const openCenterlineInVirtualEndo = useCallback(async (id: string, name: string): Promise<"ok" | "no-series" | "no-path" | "failed"> => {
    const sr = seriesRef.current;
    const study = launchStudyRef.current;
    if (!sr || !study) return "no-series"; // 連結したボリュームは、1 つのシリーズとして開けない
    const points = getCenterlinePoints(id);
    if (!points || points.length < 2) return "no-path";
    try {
      const series = (await fetchSeries(sr.studyUid)).find((x) => x.seriesInstanceUid === sr.seriesUid);
      if (!series) return "failed";
      openVirtualEndo({ study: { ...study, studyInstanceUid: sr.studyUid }, series, c: sr.c, t: sr.t, importPath: { name, points } });
      return "ok";
    } catch {
      return "failed";
    }
  }, []);
  const analyzeCenterline = useCallback((id: string, name: string) => {
    setBoneClick(null);
    setPointMode(false);
    setMeasureMode(false);
    setCutTargetId(null);
    setVolumeCutOn(false);
    setAnalyzeTarget({ id, name });
  }, []);

  const onBoneClickMode = useCallback((next: BoneClick | null) => {
    setPointMode(false);
    setMeasureMode(false);
    setCutTargetId(null);
    setVolumeCutOn(false);
    setBoneClick(next);
  }, []);

  const labelColoringDeps = (): LabelColoringDeps => ({
    get: getLabelColoring,
    set: setLabelColoring,
    status: getLabelColoringStatus,
    roiCount: () => getSceneObjects().filter((o) => o.kind === "roi").length,
    effective: () => pathTraceOnRef.current && modeRef.current === "VR",
  });

  // 外部（main の中継）からの切り取り。画面の操作と同じ入口（VolumeCutController）を使う。
  useEffect(() => {
    const d = desktop();
    if (!d?.onViewerCmd || !d.viewerCmdResult) return;
    return d.onViewerCmd((cmd) => {
      if (cmd.kind === "list3dShading" || cmd.kind === "apply3dShading") {
        void executeShadingCommand({ view: viewRef.current }, cmd)
          .catch(() => ({ ok: false, error: "viewer-failed" }))
          .then((r) => d.viewerCmdResult?.(cmd.reqId, r));
        return;
      }
      if (cmd.kind === "save3dCutSeg") {
        const ctl = volumeCutRef.current;
        const reply = (r: { ok: boolean; error?: string; data?: unknown }) => d.viewerCmdResult?.(cmd.reqId, r);
        if (!ctl || !segCtxRef.current) reply({ ok: false, error: "no-viewer" });
        else if (segConfirmRef.current) reply({ ok: false, error: "busy" });
        else if (ctl.getOpsCount() === 0) reply({ ok: false, error: "no-cuts" });
        else {
          const st = ctl.getState();
          setSegConfirm({ reqId: cmd.reqId, cuts: st.cuts, ml: st.volumeMl, busy: false });
        }
        return;
      }
      if (cmd.kind === "set3dRenderMode") {
        const m = (cmd.params as { mode?: unknown } | undefined)?.mode;
        const next = typeof m === "string" ? RENDER_MODE_FROM_MCP[m] : undefined;
        if (!next) d.viewerCmdResult?.(cmd.reqId, { ok: false, error: "bad-param:mode" });
        else if (!viewRef.current) d.viewerCmdResult?.(cmd.reqId, { ok: false, error: "no-viewer" });
        else {
          onModeRef.current(next);
          d.viewerCmdResult?.(cmd.reqId, { ok: true, data: { mode: m } });
        }
        return;
      }
      if (cmd.kind === "set3dPhase") {
        const reply = (r: { ok: boolean; error?: string; data?: unknown }) => d.viewerCmdResult?.(cmd.reqId, r);
        const dir = phaseDirRef.current;
        const idx = clampPhase((cmd.params as { index?: unknown } | undefined)?.index, phaseSourcesRef.current.length);
        if (!viewRef.current) reply({ ok: false, error: "no-viewer" });
        else if (idx === null) reply({ ok: false, error: "bad-param:index" });
        else if (!dir) reply({ ok: false, error: "phase-unavailable" });
        else {
          const previousIndex = dir.getState().index;
          void dir.goTo(idx).then((r) => {
            if (r.ok) reply({ ok: true, data: { index: r.index, count: dir.getState().count, previousIndex } });
            else reply({ ok: false, error: r.reason === "blocked" ? "phase-blocked" : r.reason === "range" ? "bad-param:index" : r.reason });
          });
        }
        return;
      }
      if (cmd.kind === "set3dLabelColoring") {
        d.viewerCmdResult?.(cmd.reqId, executeLabelColoringCommand(labelColoringDeps(), cmd));
        return;
      }
      if (cmd.kind === "set3dClipBox") {
        const show = () => {
          setClipOn(true);
          viewRef.current?.setClipEnabled(true);
        };
        d.viewerCmdResult?.(cmd.reqId, executeClipBoxCommand({ view: viewRef.current, show }, cmd));
        return;
      }
      if (cmd.kind === "set3dSmoothing") {
        void executeSmoothingCommand({ view: viewRef.current }, cmd)
          .catch(() => ({ ok: false, error: "viewer-failed" }))
          .then((r) => d.viewerCmdResult?.(cmd.reqId, r));
        return;
      }
      if (cmd.kind === "create3dThresholdSurface" || cmd.kind === "remove3dThresholdSurface") {
        void executeThresholdSurfaceCommand(surfaceDepsFor(viewRef.current, legendUnitRef.current), cmd)
          .catch(() => ({ ok: false, error: "viewer-failed" }))
          .then((r) => d.viewerCmdResult?.(cmd.reqId, r));
        return;
      }
      if (cmd.kind === "simplify3dSurface") {
        void executeMeshQualityCommand(meshQualityDeps, cmd)
          .catch(() => ({ ok: false, error: "viewer-failed" }))
          .then((r) => d.viewerCmdResult?.(cmd.reqId, r));
        return;
      }
      if (cmd.kind === "list3dPresets" || cmd.kind === "apply3dPreset") {
        const preset3dDeps = {
          ready: !!viewRef.current,
          mode: modeRef.current,
          modality: modalityRef.current,
          select: (value: string, preset?: Preset3d) => onPresetRef.current(value, preset),
        };
        void executePreset3dCommand(preset3dDeps, cmd)
          .catch(() => ({ ok: false, error: "viewer-failed" }))
          .then((r) => d.viewerCmdResult?.(cmd.reqId, r));
        return;
      }
      const image = viewRef.current?.getSceneParts().imageData;
      const deps = {
        labelColoring: () => labelColoringSnapshot(labelColoringDeps()),
        clipBox: () => {
          const box = viewRef.current?.getClipBox();
          return box ? clipBoxState(box) : null;
        },
        controller: volumeCutRef.current,
        geom: image ? geomFromImageData(image) : null,
        mode: modeRef.current,
        smoothing: () => {
          const sm = viewRef.current?.getSmoothing();
          return sm ? { sigmaMm: sm.sigmaMm, computing: sm.computing } : null;
        },
        phase: () => {
          const dir = phaseDirRef.current;
          if (!dir) return null;
          const st = dir.getState();
          return { index: st.index, count: st.count, held: st.hold, label: phaseSourcesRef.current[st.index]?.label };
        },
      };
      void executeVolumeCutCommand(deps, cmd)
        .catch(() => ({ ok: false, error: "viewer-failed" }))
        .then((r) => d.viewerCmdResult?.(cmd.reqId, r));
    });
  }, []);

  // 最小値投影では切った所に最大値を書く（最小値のままだと切った所が投影に残る）。
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !volumeCut) return;
    const sync = () => volumeCut.setFill(mode === "MINIP" ? "max" : "min");
    sync();
    return view.onStateChanged(sync);
  }, [mode, volumeCut]);

  const mode2 = status?.mode === "standalone" ? "standalone" : "web";

  const start = useCallback(async () => {
    let ctx: Viewer3DContext | null = null;
    try {
      ctx = parseViewer3dCtx<Viewer3DContext>(localStorage.getItem(VIEWER3D_CTX_KEY));
    } catch {
      ctx = null;
    }
    ctxRef.current = ctx;
    if (!ctx?.study) {
      setPhase("error");
      setMessage(t("viewer3d.noContext"));
      return;
    }
    // web も対応: imageId は BFF(WADO-RS) 経由の wadouri。ボリューム構築は cornerstone が
    // 各スライスを BFF から読み込む（standalone と同一経路）。描画は pure vtk.js。

    setPhase("loading");
    setMessage(t("viewer3d.loading"));

    try {
      await ensureCornerstoneInitialized();

      let series = ctx.series;
      if (!series) {
        const list = await fetchSeries(ctx.study.studyInstanceUid);
        series = list.slice().sort((a, b) => b.numberOfInstances - a.numberOfInstances)[0];
      }
      if (!series) {
        setPhase("error");
        setMessage(t("viewer3d.noSeries"));
        return;
      }
      // 連結: 複数のシリーズにまたがるので、1 本のシリーズに紐づく機能（2D の ROI・サーバー上のオブジェクト・
      // 中心線の派生シリーズ保存）は出さない（seriesRef を持たない）。
      const cc = ctx.concat ? await resolveConcatStack(ctx.concat.parts, mode2) : null;
      if (cc && !cc.ok) {
        setPhase("error");
        setMessage(concatFailureMessage(cc, t));
        return;
      }
      // 面内の格子が違う連結: 元のスライスを並べず、共通の格子へ再サンプルしたメモリ内ボリュームにする。
      const rs = cc?.ok && cc.kind === "resample" ? cc : null;
      const baseTitle = ctx.concat ? ctx.concat.labels.join(" + ") : series.seriesDescription || series.seriesInstanceUid;
      for (const p of ctx.concat?.parts ?? [{ study: ctx.study, series }]) await refuseVideoSeries(p.study.studyInstanceUid, p.series.seriesInstanceUid, "volumeSpacing.screen.viewer3d");
      setTitle(ctx.phase ? `${baseTitle}${t("series.concat.phaseTitle", { n: ctx.phase.index + 1, total: ctx.phase.total, label: ctx.phase.label })}` : baseTitle);
      modalityRef.current = series.modality;
      launchStudyRef.current = ctx.study;
      // 箱の切り出し保存に使う（1 本のシリーズに紐づくときだけ）。
      cropSourceRef.current = ctx.concat ? null : { study: ctx.study, series, mode: mode2, c: ctx.c ?? 0, t: ctx.t ?? 0 };
      seriesRef.current = ctx.concat ? null : {
        studyUid: ctx.study.studyInstanceUid,
        seriesUid: series.seriesInstanceUid,
        seriesDesc: series.seriesDescription || series.seriesInstanceUid,
        c: ctx.c ?? 0,
        t: ctx.t ?? 0,
      };
      // 3D 定規は主ボリュームのシリーズに紐づけて、患者単位ドキュメントへ保存・他窓と共有する。
      // 連結した体積は 1 つのシリーズに属さないので、定規は保存しない。
      if (ctx.concat) {
        releaseMeasures();
        setRoi3dContext({});
      } else {
        await openMeasures(ctx.study, series.seriesInstanceUid);
      }

      // 起動元タイルで表示中だった C/T のスタックのみをボリューム化する（マルチチャンネル/
      // マルチタイムフレームのシリーズで異なる C/T の画像が混在するのを防ぐ）。
      let imageIds: string[];
      // メモリ量の事前予測に使う（layout が取れなかったフォールバック経路では予測しない）。
      let guardLayout: SeriesLayoutDto | null = null;
      if (cc?.ok) {
        guardLayout = cc.dto;
        imageIds = cc.kind === "stack" ? cc.imageIds : [];
      } else try {
        const layout = await fetchSeriesLayout(ctx.study.studyInstanceUid, series.seriesInstanceUid);
        const c0 = Math.min(Math.max(0, ctx.c ?? 0), Math.max(0, layout.nC - 1));
        const t0 = Math.min(Math.max(0, ctx.t ?? 0), Math.max(0, layout.nT - 1));
        guardLayout = layout;
        if (seriesRef.current) seriesRef.current = { ...seriesRef.current, c: c0, t: t0 };
        const sr = seriesRef.current;
        if (sr && layout.frameOfReferenceUID) {
          setPointCtx({ patientKey: derivePatientKey(ctx.study), forUid: layout.frameOfReferenceUID, studyUid: sr.studyUid, seriesUid: sr.seriesUid, c: c0, t: t0 });
        }
        if (ctx.range) {
          // 範囲つき: 全体に黙って戻さない（フォールバックもしない）。
          const ranged = rangedStackIds(layout, mode2, ctx.study.studyInstanceUid, series.seriesInstanceUid, c0, t0, ctx.range);
          if (!ranged.ok) {
            setPhase("error");
            setMessage(t(`series.range.fail.${ranged.reason}`));
            return;
          }
          imageIds = ranged.imageIds;
        } else {
          imageIds = imageIdsForCT(layout, mode2, c0, t0, ctx.study.studyInstanceUid, series.seriesInstanceUid);
        }
        if (!ctx.range && imageIds.length < 3 && layout.nC <= 1 && layout.nT <= 1) {
          const instances = await fetchInstances(ctx.study.studyInstanceUid, series.seriesInstanceUid);
          imageIds = instances.map((i) =>
            imageIdForInstance(mode2, i.sopInstanceUid, ctx.study.studyInstanceUid, series.seriesInstanceUid),
          );
        }
      } catch {
        if (ctx.range) {
          // 範囲つきでレイアウトが取れないときは、全体を組まずに止める。
          setPhase("error");
          setMessage(t("series.range.fail.invalid"));
          return;
        }
        const instances = await fetchInstances(ctx.study.studyInstanceUid, series.seriesInstanceUid);
        imageIds = instances.map((i) =>
          imageIdForInstance(mode2, i.sopInstanceUid, ctx.study.studyInstanceUid, series.seriesInstanceUid),
        );
      }
      if (!rs && imageIds.length < 3) {
        setPhase("error");
        setMessage(t("viewer3d.needVolume"));
        return;
      }
      // 時相が複数あるシリーズでは、定規に時相を持たせ、合う時相だけに出す。
      if (!ctx.concat && (guardLayout?.nT ?? 1) > 1 && seriesRef.current) {
        setMeasureView({ seriesUid: series.seriesInstanceUid, t: seriesRef.current.t });
      }
      if (tooFineForVolumeRendering(guardLayout)) {
        // ボクセルが描画ライブラリの最小のスラブより細かい（顕微鏡など）。組んでも真っ黒になるので、理由を出して止める
        setPhase("error");
        setMessage(t("volume.tooFine", { voxel: String(finestVoxelMm(guardLayout)?.toPrecision(3)), min: String(MIN_SLAB_MM) }));
        return;
      }

      // ボリューム構築で確保しようとする量を先に見積もり、バジェットを超えるなら確認する
      // （fw/volume-memory-guard.md V2）。予測不能・警告 OFF・利用者が続行なら素通り。
      const memDecision = rs ? { proceed: confirmConcatResampleMemory(rs.plan, t), enforceMaxBytes: undefined } : await confirmVolumeMemory({
        layout: guardLayout,
        sliceCount: imageIds.length,
        modality: series.modality,
        target: "viewer3d",
        t18n: t,
      });
      if (!memDecision.proceed) {
        // キャンセル時はビューア画面が空のままになるので、理由を出しておく。
        setPhase("error");
        setMessage(t("common.volumeMemCanceled"));
        return;
      }

      // web: 全スライスを 1 リクエストで BFF キャッシュに載せてから volume 構築（個別 WADO-RS 往復を回避）。
      if (mode2 === "web") {
        for (const p of ctx.concat?.parts ?? [{ study: ctx.study, series }]) {
          try {
            await prefetchSeries(p.study.studyInstanceUid, p.series.seriesInstanceUid);
          } catch {
            /* prefetch は最適化。失敗しても個別取得で続行 */
          }
        }
      }

      const volId = `graphy-viewer3d-vol:${ctx.concat ? concatTileId(ctx.concat.parts.map((p) => ({ study: p.study.studyInstanceUid, series: p.series.seriesInstanceUid }))) : series.seriesInstanceUid}`;
      const built = rs
        ? await buildConcatResampledVolume({
            mode: mode2, sources: ctx.concat!.parts, parts: rs.parts, plan: rs.plan, volumeId: volId,
            onProgress: (f) => setMessage(t("concat.resampling", { pct: Math.round(f * 100) })),
          })
        : await buildMprVolume(imageIds, series.modality, volId, {
        maxBytes: memDecision.enforceMaxBytes,
      });
      setTilt(built.corrected ? (built.tiltAngleDeg ?? null) : null);
      // 体積のスライス順の SOP・深さの対応は、時相ごとに違う（4D の時相は別の画像）ので、切り替えのたびにも呼ぶ。
      const applyBuiltMeta = (b: BuildVolumeResult) => {
        if (b.sortedImageIds) {
          const ids = b.sortedImageIds;
          // 体積のスライス順の SOP → 格子番号（2D の ROI を、描かれている画像と同じスライスに載せる。補間した面には載せない）。
          // 切り出したフレームは画像内の SOP が別の値になるので、URL の SOP（元のファイル）を先に使う。
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const sops = ids.map((id) => sopFromImageId(id) ?? (((metaData.get("sopCommonModule", id) ?? {}) as any).sopInstanceUID as string | undefined));
          setSopToK(sopGridIndexMap(sops, b.grid?.gridIndexOf, ids.map(frameNumberOfImageId)));
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          setImageForUid(((metaData.get("imagePlaneModule", ids[0]!) ?? {}) as any).frameOfReferenceUID ?? null);
        } else {
          setSopToK(undefined);
          setImageForUid(null);
        }
        setDepthNote(volumeDepthNote(b.geometry, b.grid));
        setVolumeDepth({
          gridIndexOf: b.grid?.gridIndexOf ?? (b.sortedImageIds ? b.geometry.order.map((_, i) => i) : undefined),
          widths: b.geometry.widths,
          positions: b.geometry.positions.map((p) => p - b.geometry.positions[0]),
          gridCount: b.grid?.count ?? b.geometry.positions.length,
          source: b.geometry.source,
          kind: b.geometry.kind,
        });
      };
      applyBuiltMeta(built);
      setVolumeId(volId);
      volIdRef.current = volId;
      // 先頭スライスのメタデータ（RescaleType）から単位を決める。imageId が無い連結の再サンプルはモダリティ既定。
      const firstId = built.sortedImageIds?.[0];
      // 2D で校正（SUV など）を掛けていれば、その単位が 3D の値の単位（値は下で換算する）。
      const cal = rs ? undefined : ctx.cal;
      calScaleRef.current = cal?.scale ?? 1;
      appliedCalRef.current = cal;
      calSyncableRef.current = !rs;
      baseLegendUnitRef.current = legendUnit(firstId ? resolveValueUnit(firstId) : undefined, series.modality);
      setCalNote(cal ? cal.unit : "");
      setLegendUnitText(cal?.unit ?? baseLegendUnitRef.current);

      // Cornerstone が構築したボリュームから scalar 付き vtkImageData を組み立てて pure vtk へ渡す
      // （streaming volume の imageData は scalar を pointData に持たないため作り直す）。
      const imageData = vtkImageDataFromVolume(volId);
      if (!vpRef.current || !imageData) {
        setPhase("error");
        setMessage(t("viewer3d.error"));
        return;
      }
      // 校正値の空間へ換算する（W/L の既定・凡例・不透明度・計測はすべてこの画素を読む）。
      if (cal && cal.scale !== 1) {
        const sc = imageData.getPointData().getScalars();
        const converted = scaleScalars(sc.getData() as ArrayLike<number>, cal.scale);
        sc.setData(converted as Float32Array);
        sc.modified();
        imageData.modified();
      }

      // GPU の 3D テクスチャ寸法上限を超えるボリュームは、続行してもテクスチャ確保に失敗して
      // 無言で真っ黒になるだけなので、警告ではなくエラーで止める（fw/volume-memory-guard.md V4）。
      // RAM のバジェットとは別の天井であることに注意（枚数が少なくても面内が大きければ超える）。
      const maxTexDim = getMax3dTextureSize();
      const overDim = findExceeding3dTextureDim(imageData.getDimensions?.(), maxTexDim);
      if (overDim !== null) {
        setPhase("error");
        setMessage(
          t("viewer3d.texture3dTooLarge", { dim: String(overDim), maxDim: String(maxTexDim) }),
        );
        return;
      }

      // scalar 範囲から既定 W/L を決める。
      let range: [number, number] = [0, 1];
      try {
        const r = imageData.getPointData().getScalars().getRange();
        if (Array.isArray(r) && r.length >= 2) range = [r[0], r[1]];
      } catch {
        /* ignore */
      }
      // 初期窓: 2D で調整した窓 ＞ DICOM の窓タグ ＞ 自動窓（設定が「全範囲」なら常に全範囲）。リセットも同じ窓へ戻す。
      let initialMode: InitialWindowMode = "auto";
      try {
        initialMode = parseInitialWindowMode((await fetchSettings())["viewer3d.initialWindow"]);
      } catch {
        /* 設定が読めなければ自動 */
      }
      const calScale = cal?.scale ?? 1;
      const sorted = built.sortedImageIds;
      const tagWindow = sorted?.length
        ? seriesTagWindow(
            [sorted[0], sorted[Math.floor(sorted.length / 2)], sorted[sorted.length - 1]].map((id) => metaData.get("voiLutModule", id)),
            calScale,
          )
        : null;
      const paddingId = sorted?.[Math.floor(sorted.length / 2)] ?? imageIds[0];
      const { win: wl, source, reason } = resolveInitialWindow({
        mode: initialMode,
        ctxWindow: rs ? null : ctx.win,
        tagWindow,
        scalars: imageData.getPointData().getScalars().getData() as ArrayLike<number>,
        range,
        padding: rs ? null : volumePaddingRange(paddingId, calScale),
      });
      // 画像の指定する階調。表しか無いシリーズは、表の区間を既定の窓にする（窓を変えると線形）。
      const seriesTone = await seriesToneOf(sorted ?? imageIds);
      const tone: ToneRender | null = seriesTone?.kind === "voilut" ? { kind: "voilut", lut: seriesTone.lut, scale: calScale } : seriesTone;
      if (seriesTone?.kind === "voilut") {
        const d = voiLutDomain(seriesTone.lut);
        wl.center = (calScale * (d.lower + d.upper)) / 2;
        wl.width = calScale * (d.upper - d.lower);
      }
      setToneName(seriesTone ? (seriesTone.kind === "sigmoid" ? "SIGMOID" : "VOI LUT") : null);
      wlDefaultRef.current = wl;
      wlDefaultSourceRef.current = seriesTone?.kind === "voilut"
        ? { origin: "header" }
        : reason
          ? { origin: source, reason, dicom: tagWindow ?? undefined, data: { lo: range[0], hi: range[1] } }
          : { origin: source };
      setWlSource(wlDefaultSourceRef.current);

      const scheme = await resolveSchemeFor(built.sortedImageIds?.[0] ?? imageIds[0]);
      if (!vpRef.current) return;
      const view = createVtkVolumeView(vpRef.current, imageData, {
        scheme,
        mode: "VR",
        center: wl.center,
        width: wl.width,
        tone,
        onWindowDrag: () => setWlSource({ origin: "user" }),
      });
      viewRef.current = view;
      // 元の値の読み先は、いま表示している時相のボリューム（時相を変えると読み先も変わる）。
      const ctl = createVolumeCut(view, () => volIdRef.current, () => calScaleRef.current);
      volumeCutRef.current = ctl;
      setVolumeCut(ctl);
      const modality = series.modality;
      setBoneClick(null);
      const makeBone = (c: VolumeCutController) =>
        createBoneRemoval(
          c,
          () => (modality !== "CT" ? "not-ct" : calScaleRef.current !== 1 ? "calibrated" : "ok"),
          () => t("bone.highlightName"),
          () => t("bone.sampleName"),
        );
      setBoneRemoval(ctl && makeBone(ctl));
      // 背景色（環境設定）。読めなければ黒のまま。設定を変えたら開き直すと反映する（2D と同じ）。
      fetchSettings()
        .then((m) => {
          if (viewRef.current !== view) return;
          view.setBackground(hexToRgb01(m["viewer3d.background"]));
          const gpuMb = Number(m["viewer3d.gpuMemoryMb"]);
          setGpuMemoryMb(Number.isFinite(gpuMb) && gpuMb > 0 ? gpuMb : null);
          const quality = parseRenderQuality(m["viewer3d.renderQuality"]);
          view.setRenderQuality(quality);
          setRenderQuality(quality);
          const ps = m[PRESET_SHADING_KEY] !== "off";
          presetShadingRef.current = ps;
          setPresetShading(ps);
          // 既定のプリセット（Cinematic）があれば、開いたときに 1 回だけ適用する。見つからない・適用できないときは既定の見た目のまま開く。
          try {
            const defId = extractDefaultPresetId(m);
            const pr = defId ? extractCinematicPresets(m).items.find((x) => x.id === defId) : undefined;
            if (pr) {
              view.setCinematic(clampPresetToRange(pr.params, view.getScalarRange()).params);
              setCinematicLook(presetLook(pr));
            }
          } catch {
            /* 既定の見た目のまま */
          }
        })
        .catch(() => undefined);
      // mesh / 3D ROI アクターを同一 vtk シーンへ重畳するため renderer を接続。
      try {
        const parts = view.getSceneParts();
        attachSceneRenderer({
          renderer: parts.renderer,
          render: parts.render,
        });
        const geom = geomFromImageData(parts.imageData);
        setSceneGeom(geom);
        // クリップ箱（埋め込み表示）の基準幾何を設定し、クロップ変化を購読して
        // 埋め込みオブジェクトをボリュームと一緒にカットする。
        setClipContext(geom);
        // 表面の値の色分けの元＝表示中のボリューム。校正の切替（in-place の換算）に追随するよう、呼ぶたびに今の値と単位を返す。
        setSurfaceValueSource(() => {
          const g = geomFromImageData(view.getSceneParts().imageData);
          const sc = view.getSceneParts().imageData?.getPointData?.()?.getScalars?.();
          // 色分けは切る前の値で。
          const data = (volumeCutRef.current?.uncutData() ?? sc?.getData?.()) as ArrayLike<number> | undefined;
          return g && data ? { scalars: data, geom: g, unit: legendUnitRef.current } : null;
        });
        view.subscribeClip((extent) => updateClip(extent));
      } catch {
        /* シーン重畳が使えなくてもボリューム表示は継続 */
      }

      // ── 時相の切替（3D 窓の中で、同じ画像データの画素だけを入れ替える。ページは読み直さない）──
      phaseDirRef.current?.dispose();
      setPhaseDir(null);
      setPhaseSources([]);
      setPhaseUnavailable(null);
      setPhaseReg({ running: null, fraction: 0, results: {} });
      const sr0 = seriesRef.current;
      const phaseParts = ctx.phaseParts && ctx.phaseParts.length >= 2 ? ctx.phaseParts.map((p) => ({ part: p, label: p.label })) : undefined;
      const sources = ctx.concat || !sr0 ? [] : phaseList({ studyUid: sr0.studyUid, seriesUid: sr0.seriesUid, c: sr0.c, nT: guardLayout?.nT ?? 1, parts: phaseParts });
      if (sources.length >= 2 && sr0) {
        setPhaseSources(sources);
        const avail = phaseAvailability({ phaseCount: sources.length, calScale: cal?.scale ?? 1, resampled: !!rs || !!ctx.concat });
        if (!avail.ok) {
          setPhaseUnavailable(avail.reason);
        } else {
          const startIndex = phaseParts ? Math.min(Math.max(0, ctx.phase?.index ?? 0), sources.length - 1) : Math.min(sr0.t, sources.length - 1);
          const img0 = view.getSceneParts().imageData;
          const d0 = img0.getDimensions() as number[];
          const bpe = (img0.getPointData().getScalars().getData() as { BYTES_PER_ELEMENT?: number }).BYTES_PER_ELEMENT ?? 4;
          const hold = phaseHoldPlan({ volumeBytes: d0[0] * d0[1] * d0[2] * bpe, phaseCount: sources.length, budgetBytes: getAppliedVolumeMaxMb() * 1024 * 1024 }).hold;
          const builtByIdx = new Map<number, BuildVolumeResult>([[startIndex, built]]);
          const inflight = new Map<number, Promise<string>>();
          const idOf = (i: number) => (i === startIndex ? volId : phaseVolumeId(volId, sources[i]));
          const build = async (i: number): Promise<string> => {
            const src = sources[i];
            const vid = idOf(i);
            if (cache.getVolume(vid)) return vid;
            const layout = await fetchSeriesLayout(src.studyUid, src.seriesUid);
            const c = Math.min(Math.max(0, src.c), Math.max(0, layout.nC - 1));
            const tt = Math.min(Math.max(0, src.t), Math.max(0, layout.nT - 1));
            let ids: string[];
            if (ctx.range) {
              const ranged = rangedStackIds(layout, mode2, src.studyUid, src.seriesUid, c, tt, ctx.range);
              if (!ranged.ok) throw new Error("range");
              ids = ranged.imageIds;
            } else {
              ids = imageIdsForCT(layout, mode2, c, tt, src.studyUid, src.seriesUid);
            }
            if (ids.length < 3) throw new Error("slices");
            if (mode2 === "web") await prefetchSeries(src.studyUid, src.seriesUid).catch(() => undefined);
            builtByIdx.set(i, await buildMprVolume(ids, series.modality, vid, { maxBytes: memDecision.enforceMaxBytes }));
            // 位置の情報が先頭の時相の格子と違う時相だけ、その格子へ再サンプルして剛体位置合わせする（揃っていれば通らない）。
            if (phaseParts && i !== startIndex) await alignToStartGrid(i, vid);
            return vid;
          };
          let fixedReg: Promise<ReturnType<typeof regVolumeFromGeom> | null> | null = null;
          const getFixedReg = () => {
            fixedReg ??= (async () => {
              await build(startIndex); // 保持していないとき、先頭の時相が外れていれば作り直す（キャッシュにあれば何もしない）
              const img = vtkImageDataFromVolume(volId);
              const g = img ? geomFromImageData(img) : null;
              return img && g ? regVolumeFromGeom(img.getPointData().getScalars().getData() as ArrayLike<number>, g) : null;
            })();
            return fixedReg;
          };
          const alignToStartGrid = async (i: number, vid: string): Promise<void> => {
            const img = vtkImageDataFromVolume(vid);
            const g = img ? geomFromImageData(img) : null;
            const startGeom = geomFromImageData(img0);
            if (!img || !g || !startGeom || gridDiff(startGeom, g).length === 0) return;
            const fixed = await getFixedReg();
            const startVol = cache.getVolume(volId) as unknown as { dimensions: number[]; spacing: number[]; origin: number[]; direction: number[]; metadata: Record<string, unknown> } | undefined;
            if (!fixed || !startVol) throw new Error("phase-register: start volume unavailable");
            const moving = regVolumeFromGeom(img.getPointData().getScalars().getData() as ArrayLike<number>, g);
            setPhaseReg((p) => ({ ...p, running: i, fraction: 0 }));
            try {
              const r = await registerPhase(fixed, moving, { onProgress: (f) => setPhaseReg((p) => ({ ...p, running: i, fraction: f })) });
              try { cache.removeVolumeLoadObject(vid); } catch { /* すでに無い */ }
              const md = { ...startVol.metadata, BitsAllocated: 32, BitsStored: 32, HighBit: 31 };
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              (volumeLoader.createLocalVolume as any)(vid, {
                metadata: md,
                dimensions: [...startVol.dimensions],
                spacing: [...startVol.spacing],
                origin: [...startVol.origin],
                direction: [...startVol.direction],
                scalarData: r.values,
              });
              const sb = builtByIdx.get(startIndex);
              if (sb) builtByIdx.set(i, sb); // 格子は先頭の時相と同じ（深さの対応も同じ）
              setPhaseReg((p) => ({ running: null, fraction: 1, results: { ...p.results, [i]: { applied: r.applied, before: r.before, after: r.after, translationMm: r.translationMm, eulerDeg: r.eulerDeg, error: r.error } } }));
            } catch (e) {
              setPhaseReg((p) => ({ ...p, running: null }));
              throw e;
            }
          };
          const director = new PhaseDirector({
            sources,
            startIndex,
            hold,
            ensure: (i) => {
              let p = inflight.get(i);
              if (!p) {
                p = build(i).finally(() => inflight.delete(i));
                inflight.set(i, p);
              }
              return p;
            },
            read: (vid) => {
              const img = vtkImageDataFromVolume(vid);
              const g = img ? geomFromImageData(img) : null;
              return img && g ? { values: img.getPointData().getScalars().getData() as ArrayLike<number>, geom: g } : null;
            },
            currentGeom: () => {
              const img = viewRef.current?.getSceneParts().imageData;
              return img ? geomFromImageData(img) : null;
            },
            apply: (i, vid, values) => {
              const v = viewRef.current;
              if (!v) return;
              volIdRef.current = vid;
              setVolumeId(vid);
              v.replaceScalars(values);
              // 切り取りは新しい画素に掛け直す。骨の除去（元の画素から作った物）は外れるので、履歴を消して作り直す。
              const dropped = volumeCutRef.current?.rebase() ?? 0;
              if (dropped > 0) {
                clearUndo();
                setBoneClick(null);
                const c = volumeCutRef.current;
                setBoneRemoval(c && makeBone(c));
              }
              const b = builtByIdx.get(i);
              if (b) applyBuiltMeta(b);
              const src = sources[i];
              const sr = seriesRef.current;
              if (sr) seriesRef.current = { ...sr, studyUid: src.studyUid, seriesUid: src.seriesUid, seriesDesc: phaseParts ? src.label : sr.seriesDesc, c: src.c, t: src.t };
              if (phaseParts) {
                // 時相が別のシリーズ: 前の時相の定規を保存して手放し、この時相のシリーズのを読む。
                if (sr && sr.seriesUid !== src.seriesUid) {
                  clearUndo();
                  void openMeasures(phaseParts[i].part.study, src.seriesUid);
                }
              } else if ((guardLayout?.nT ?? 1) > 1) {
                setMeasureView({ seriesUid: src.seriesUid, t: src.t });
              }
              setPointCtx((prev) => (prev ? { ...prev, studyUid: src.studyUid, seriesUid: src.seriesUid, c: src.c, t: src.t } : prev));
              // 2D から同じ時相で開き直されたら読み直さず、別の時相なら読み直す（コンテキストの同一性を、いまの時相に合わせる）。
              const cur = ctxRef.current;
              if (cur) {
                ctxRef.current = phaseParts
                  ? { ...cur, study: phaseParts[i].part.study, series: phaseParts[i].part.series, t: 0, phase: { index: i, total: sources.length, label: src.label } }
                  : { ...cur, t: src.t };
              }
              setTitle(`${phaseParts ? src.label : baseTitle}${t("viewer3d.phase.title", { n: i + 1, total: sources.length, label: src.label })}`);
            },
            release: (vid) => {
              try {
                cache.removeVolumeLoadObject(vid);
              } catch {
                /* すでに無い */
              }
            },
            blockers: () => {
              const c = voxelDerivedCounts();
              const bone = !!volumeCutRef.current?.getOps().some(isBoneOp);
              const b: PhaseBlockers = { total: c.objects + c.measurements + (bone ? 1 : 0), objects: c.objects, measurements: c.measurements, bone };
              return b;
            },
            discard: () => discardVoxelDerived(),
          });
          director.setStartVolume(volId);
          setPhaseDir(director);
          phaseDirRef.current = director;
          try {
            setPhaseFps(Math.max(1, Math.min(30, Number((await fetchSettings())["viewer.cineFps"]) || 10)));
          } catch {
            /* 既定の fps のまま */
          }
        }
      }
      setPhase("ready");
    } catch (e) {
      setPhase("error");
      // WebGL コンテキストを取れない場合は原因が分かる案内にする（vtk.js の生の
      // "Cannot create proxy with a non-object..." では利用者が対処できない）。
      // 同様に、キャッシュ上限超過も対処を書いた案内に差し替える（fw/volume-memory-guard.md V1）。
      setMessage(
        e instanceof VolumeRefusedError ? e.message :
        isWebGLContextUnavailable(e)
          ? t("viewer3d.glLost")
          : isCacheSizeExceeded(e)
            ? t("common.volumeMemExceeded", { budgetMb: String(getAppliedVolumeMaxMb()) })
            : e instanceof ConcatResampleError
              ? concatResampleErrorMessage(e, t)
              : e instanceof SliceDuplicatesError
                ? t("volumeDepth.duplicates")
                : `${t("viewer3d.error")}: ${String(e)}`,
      );
    }
  }, [mode2, t, releaseMeasures, openMeasures]);

  // 3D ウィンドウが開いたまま 2D から別のシリーズ/C/T で再起動されたら、新しいコンテキストで読み込み直す。
  // 状態（ボリューム・シーンオブジェクト・各種オーバーレイ）が多いので、個別に初期化せず画面ごと再読込する。
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== VIEWER3D_CTX_KEY) return;
      const next = parseViewer3dCtx<Viewer3DContext>(e.newValue);
      if (viewer3dCtxChanged(ctxRef.current, next)) window.location.reload();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  // 開いたまま 2D の校正が変わったとき: 帯で知らせ、［読み直す］で画素だけを換算し直す（ページは読み直さない）。
  // 校正は同一性キーに入れていない（入れると置いた計測・メッシュ・視点まで消える）。
  const calCtxRef = useRef<(next: Viewer3DContext | null) => void>(() => undefined);
  calCtxRef.current = (next) => {
    if (!next || phaseRef.current !== "ready") return;
    if (viewer3dCtxChanged(ctxRef.current, next)) return; // 別のシリーズ・範囲は、既存の再読込に任せる
    if (!viewer3dCalChanged(appliedCalRef.current, next.cal)) {
      setPendingCal(null);
      return;
    }
    if (calSyncableRef.current && next.calOrigin === "launch") {
      void applyCalSync(next.cal); // 利用者が明示して開き直した: 帯なしですぐ反映
      return;
    }
    setPendingCal({ cal: next.cal, canApply: calSyncableRef.current });
  };
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === VIEWER3D_CTX_KEY) calCtxRef.current(parseViewer3dCtx<Viewer3DContext>(e.newValue));
    };
    window.addEventListener("storage", onStorage);
    const off = subscribeViewer3dContext(() => calCtxRef.current(parseViewer3dCtx<Viewer3DContext>(localStorage.getItem(VIEWER3D_CTX_KEY))));
    return () => {
      window.removeEventListener("storage", onStorage);
      off();
    };
  }, []);

  /** 2D の校正に合わせて、ボリュームの画素と値の空間にある表示の状態だけを換算し直す。シーン・視点・クリップ・モードには触れない。 */
  const applyCalSync = async (nextCal: Viewer3DCal | undefined) => {
    const view = viewRef.current;
    const vid = volIdRef.current;
    if (!view || !vid || calBusy) return;
    setCalBusy(true);
    setCalMsg("");
    try {
      // キャッシュのモダリティ値から作り直す（換算の誤差を積み重ねない）。
      const fresh = vtkImageDataFromVolume(vid);
      if (!fresh) throw new Error("volume");
      const newScale = nextCal?.scale ?? 1;
      const oldScale = calScaleRef.current;
      const converted = scaleScalars(fresh.getPointData().getScalars().getData() as ArrayLike<number>, newScale);
      const dst = view.getSceneParts().imageData;
      const sc = dst.getPointData().getScalars();
      sc.setData(converted as Float32Array);
      sc.modified();
      dst.modified();
      const ratio = newScale / oldScale;
      const { droppedLut } = view.rescaleValues(ratio);
      wlDefaultRef.current = { center: wlDefaultRef.current.center * ratio, width: wlDefaultRef.current.width * ratio };
      calScaleRef.current = newScale;
      appliedCalRef.current = nextCal;
      volumeCutRef.current?.refill();
      setCalNote(nextCal ? nextCal.unit : "");
      setLegendUnitText(nextCal?.unit ?? baseLegendUnitRef.current);
      if (droppedLut) {
        setUserLutName(null);
        setPresetName("none");
      }
      setCalMsg(
        droppedLut
          ? t("viewer3d.calApplied.lutDropped", { unit: nextCal?.unit ?? baseLegendUnitRef.current })
          : t("viewer3d.calApplied", { unit: nextCal?.unit ?? baseLegendUnitRef.current }),
      );
      setPendingCal(null);
    } catch {
      setCalMsg(t("viewer3d.calApplyFailed"));
    } finally {
      setCalBusy(false);
    }
  };

  // プラグインが指定した視点・クリップ面。開いた直後（ready 後）と、開いたまま更新されたとき（通知）に適用する。
  // 同じシリーズのままなら読み直さず、視点と札だけが変わる（置いた計測・メッシュは残る）。
  useEffect(() => {
    if (phase !== "ready") return;
    const pv = ctxRef.current?.pluginView;
    if (shouldApplyPluginView(appliedSeqRef.current, pv)) applyPluginViewRef.current(pv!);
  }, [phase]);

  useEffect(() => {
    return subscribeViewer3dContext(() => {
      const next = parseViewer3dCtx<Viewer3DContext>(localStorage.getItem(VIEWER3D_CTX_KEY));
      if (!next || viewer3dCtxChanged(ctxRef.current, next)) return; // シリーズが変わったなら、既存の再読込（storage）に任せる
      ctxRef.current = next;
      if (phaseRef.current === "ready" && shouldApplyPluginView(appliedSeqRef.current, next.pluginView)) {
        applyPluginViewRef.current(next.pluginView!);
      }
    });
  }, []);

  // プラグインが渡した頂点ごとの値つきのメッシュ。このシリーズ向けの新しいものだけを足す（同じ key は置き換え）。
  // 窓が後から開いた分は、購読の開始時にストアが過去の分を受け取って通知する。
  useEffect(() => {
    if (phase !== "ready") return;
    const uid = seriesRef.current?.seriesUid;
    if (!uid) return; // 連結ボリュームは対象外
    const applied = new Map<string, number>();
    applyPluginSurfaces(uid, applied);
    return subscribePluginSurfaces(() => void applyPluginSurfaces(uid, applied));
  }, [phase]);

  // プラグインが渡した線の束。初めて足した線が求める表示（3 断面／物体だけ）へ 1 度だけ切り替える。
  // 既定の VR のままだと線がボリュームの中に隠れて、最初の画面に何も見えない。置き換えでは利用者の選んだ表示を変えない。
  useEffect(() => {
    if (phase !== "ready") return;
    const uid = seriesRef.current?.seriesUid;
    if (!uid) return; // 連結ボリュームは対象外
    const applied = new Map<string, number>();
    const run = () => {
      const r = applyPluginLines(uid, applied);
      if (r.firstView) onModeRef.current(r.firstView === "ortho" ? "ORTHO" : "SURFACE");
    };
    run();
    return subscribePluginLines(run);
  }, [phase]);

  // 適用のあとに視点が動いたら（向きスナップ・Reset View・マウス操作）札に「離れた」印を付ける。
  useEffect(() => {
    if (phase !== "ready") return;
    const view = viewRef.current;
    if (!view) return;
    return view.onStateChanged(() => {
      if (applyingRef.current || !appliedCamRef.current) return;
      const st = view.getState();
      const a = appliedCamRef.current;
      const moved = [...st.position, ...st.viewUp].some((v, i) => Math.abs(v - [...a.position, ...a.viewUp][i]) > 1e-6);
      if (moved) setPluginView((cur) => (cur && !cur.away ? { ...cur, away: true } : cur));
    });
  }, [phase]);

  useEffect(() => {
    if (startedRef.current || !status) return;
    startedRef.current = true;
    void start();
  }, [status, start]);

  // アンマウント時に vtk を破棄。
  useEffect(() => {
    return () => {
      releaseMeasures();
      try {
        resetScene();
      } catch {
        /* ignore */
      }
      try {
        viewRef.current?.destroy();
      } catch {
        /* ignore */
      }
      viewRef.current = null;
      phaseDirRef.current?.dispose();
    };
  }, []);

  // 現在のビューを破棄して 3D 表示を作り直す（コンテキスト喪失やビルド失敗からの復帰）。
  const retry = useCallback(() => {
    releaseMeasures();
    try {
      resetScene();
    } catch {
      /* ignore */
    }
    try {
      viewRef.current?.destroy();
    } catch {
      /* ignore */
    }
    viewRef.current = null;
    setSceneGeom(null);
    setPhase("idle");
    setMessage("");
    void start();
  }, [start]);

  // WebGL コンテキスト喪失を検知して案内する。
  // ⚠️ vtk.js は webglcontextlost を preventDefault するだけで復帰処理をしないため、
  // 何もしないと「真っ白なパネル」のまま操作不能になる（原因が利用者に分からない）。
  // 喪失したビューはここで破棄し、コンテキスト枠を解放してから再構築できるようにする。
  useEffect(() => {
    if (phase !== "ready" || !vpRef.current) return;
    const canvas = vpRef.current.querySelector("canvas");
    if (!canvas) return;
    const onLost = () => {
      setPhase("error");
      setMessage(t("viewer3d.glLost"));
      releaseMeasures();
      try {
        resetScene();
      } catch {
        /* ignore */
      }
      try {
        viewRef.current?.destroy();
      } catch {
        /* ignore */
      }
      viewRef.current = null;
    };
    canvas.addEventListener("webglcontextlost", onLost);
    return () => canvas.removeEventListener("webglcontextlost", onLost);
  }, [phase, t]);

  // コンテナのリサイズに追従。
  useEffect(() => {
    if (phase !== "ready" || !vpRef.current) return;
    const ro = new ResizeObserver(() => viewRef.current?.resize());
    ro.observe(vpRef.current);
    return () => ro.disconnect();
  }, [phase]);

  // 血管の指定を受け付けたら、直交断面の位置を標本の中に合わせる（直交断面に切り替えると色で見える）。
  const sampleAt = useBoneRemovalState(boneRemoval)?.sample?.at;
  const [ax, ay, az] = sampleAt ?? [];
  useEffect(() => {
    if (ax !== undefined && ay !== undefined && az !== undefined) setOrthoPos({ x: ax, y: ay, z: az });
  }, [ax, ay, az]);

  // プラグインの線の束: MIP・MinIP は投影像の上に重ね、スラブは厚みの範囲の線だけを重ねる（VR・Ortho・Surface は深度つきのまま）。
  useEffect(() => {
    if (phase !== "ready") return;
    const view = viewRef.current;
    if (!view) return;
    const sync = () => {
      if (mode === "MIP" || mode === "MINIP") setLinesProjection({ kind: "overlay" });
      else if (mode === "SLAB") setLinesProjection({ kind: "slab", thicknessMm: view.getSlab().thicknessMm });
      else setLinesProjection({ kind: "depth" });
    };
    sync();
    return view.onStateChanged(sync);
  }, [phase, mode]);

  // Ortho（3直交スライス）表示中は、embedded な ROI/メッシュをクリップ箱ではなく
  // 現在のスライス位置でカットするため、モード/スライス位置/幾何の変化を scene3d へ通知する。
  useEffect(() => {
    if (mode !== "ORTHO" || !sceneGeom) {
      setOrthoSlice(false, null);
      return;
    }
    const dims = sceneGeom.dims;
    const idx: [number, number, number] = [
      Math.max(0, Math.min(dims[0] - 1, Math.round(orthoPos.x * (dims[0] - 1)))),
      Math.max(0, Math.min(dims[1] - 1, Math.round(orthoPos.y * (dims[1] - 1)))),
      Math.max(0, Math.min(dims[2] - 1, Math.round(orthoPos.z * (dims[2] - 1)))),
    ];
    setOrthoSlice(true, idx);
  }, [mode, orthoPos, sceneGeom]);

  useEffect(() => {
    if (phase === "ready") viewRef.current?.setOrthoFusion(fusion.content);
  }, [phase, fusion.content]);

  modeRef.current = mode;
  phaseRef.current = phase;
  pluginViewRef.current = pluginView;

  /** 面の ON/OFF を反映してボリュームとメッシュへ渡す。 */
  const pushClipPlanes = (planes: NonNullable<Viewer3DPluginView["clipPlanes"]>, enabled: boolean[]) => {
    const on = planes.filter((_, i) => enabled[i] !== false).map((p) => ({ origin: p.origin, normal: p.normal }));
    viewRef.current?.setClipPlanes(on);
    setPluginClipPlanes(on);
  };

  /**
   * プラグインが指定した視点・クリップ面を適用する。**先に全部検証し、拒否なら何も変えない**。
   * 順序: モード → プリセット → 視点 → クリップ面。
   */
  const applyPluginView = (pv: Viewer3DPluginView) => {
    const view = viewRef.current;
    if (!view) return;
    // 拒否したら今の指定（札・面）は変えず、理由だけを札に出す。最初の指定が拒否されたときだけ、その指定を札の元にする。
    const reject = (reason: string) =>
      setPluginView((prev) => (prev ? { ...prev, error: reason } : { view: pv, away: false, error: reason, clipEnabled: [] }));
    // 検証（何も変えない）
    if (pv.camera) {
      const c = pv.camera;
      const r = cameraFromView({ direction: c.direction, up: c.up, focalPoint: c.focalPoint ?? [0, 0, 0], distanceMm: c.distanceMm ?? 1 });
      if (!r.ok) return reject(r.reason);
    }
    if (pv.clipPlanes) {
      const r = validateClipPlanes(pv.clipPlanes);
      if (!r.ok) return reject(r.reason);
    }
    appliedSeqRef.current = pv.seq;
    applyingRef.current = true;
    try {
      if (pv.mode && pv.mode !== modeRef.current) onMode(pv.mode);
      if (pv.preset !== undefined) onPreset(pv.preset);
      if (pv.camera) {
        const c = pv.camera;
        let focal = c.focalPoint ?? pv.clipPlanes?.[0]?.origin;
        if (!focal) {
          const b = view.getSceneParts().imageData.getBounds() as number[];
          focal = [(b[0] + b[1]) / 2, (b[2] + b[3]) / 2, (b[4] + b[5]) / 2];
        }
        const res = view.applyCamera({
          direction: c.direction,
          up: c.up,
          focalPoint: focal,
          distanceMm: c.distanceMm,
          projection: c.projection,
          parallelScaleMm: c.parallelScaleMm,
        });
        if (!res.ok) return reject(res.reason);
      }
      let clipEnabled: boolean[] = pluginViewRef.current?.clipEnabled ?? [];
      if (pv.clipPlanes) {
        clipEnabled = pv.clipPlanes.map(() => true);
        pushClipPlanes(pv.clipPlanes, clipEnabled);
      } else if (pluginViewRef.current?.view.clipPlanes) {
        // クリップ面を省略した更新は「変えない」。前の面と ON/OFF をそのまま持ち越す。
        pv = { ...pv, clipPlanes: pluginViewRef.current.view.clipPlanes };
      }
      const st = view.getState();
      appliedCamRef.current = { position: [...st.position], viewUp: [...st.viewUp] };
      setPluginView({ view: pv, away: false, error: null, clipEnabled });
    } finally {
      applyingRef.current = false;
    }
  };
  applyPluginViewRef.current = applyPluginView;

  const onClearPluginView = () => {
    viewRef.current?.setClipPlanes([]);
    setPluginClipPlanes([]);
    setPluginView(null);
  };

  const onTogglePluginClip = (i: number, on: boolean) => {
    const cur = pluginView;
    if (!cur?.view.clipPlanes) return;
    const enabled = cur.clipEnabled.map((v, k) => (k === i ? on : v));
    pushClipPlanes(cur.view.clipPlanes, enabled);
    setPluginView({ ...cur, clipEnabled: enabled });
  };

  const onMode = (next: VtkRenderMode) => {
    setMode(next);
    // 自作 LUT も VR プリセット（とその編集）も外さない。view 側がモードごとの意味で組み直す（VR は色＋不透明度、他は階調カーブ＋色）。
    // プリセットの選択欄は VR のときだけ出る。VR に戻ると、同じプリセット（編集後）に戻る。
    viewRef.current?.setMode(next);
    if (next === "ORTHO") viewRef.current?.setOrthoPositions(orthoPos.x, orthoPos.y, orthoPos.z);
  };

  // VR プリセット（色/不透明度 TF）。"none" でグレースケール/W-L へ。
  const onPreset = (value: string, loaded?: Preset3d): boolean => {
    const view = viewRef.current;
    setPresetName(value);
    setPresetEdited(false);
    setUserLutName(null);
    setLutName(null); // プリセットの色は LUT になる。前に選んだ組み込み LUT の名前は残さない
    setPreset3dNote("");
    if (!view) return false;
    if (value.startsWith("user:")) {
      const preset = loaded ?? presets3d.items.find((p) => `user:${p.id}` === value);
      return preset ? applyPreset3d(view, preset) : false;
    }
    if (cineBeforeUserRef.current) {
      view.setCinematic(cineBeforeUserRef.current);
      cineBeforeUserRef.current = null;
    }
    view.applyPreset(value === "none" ? null : value, { shading: presetShadingRef.current });
    return false;
  };
  /** 「VR プリセットで陰影も切り替える」の切り替え。保存に失敗したら画面も元に戻し、理由を出す（黙って成功扱いにしない）。 */
  const onTogglePresetShading = () => {
    const next = !presetShadingRef.current;
    presetShadingRef.current = next;
    setPresetShading(next);
    saveSettings({ [PRESET_SHADING_KEY]: next ? "on" : "off" }).catch(() => {
      presetShadingRef.current = !next;
      setPresetShading(!next);
      setPreset3dNote(t("viewer3d.menu.presetShading.saveFailed"));
    });
  };
  // 外部からの適用は、登録が 1 回の受け口から呼ぶので ref で最新の関数を指す。
  onPresetRef.current = onPreset;
  onModeRef.current = onMode;

  /** 戻り値は、勾配の値を値域へ丸めたか。 */
  const applyPreset3d = (view: VtkVolumeView, preset: Preset3d): boolean => {
    cineBeforeUserRef.current ??= view.getCinematic();
    view.setUserLut(preset.lut);
    const r = clampPresetToRange(preset.cine, view.getScalarRange());
    view.setCinematic(r.params);
    setPreset3dNote(r.changed ? t("viewer3d.cine.preset.clamped") : "");
    return r.changed;
  };

  /** 選択欄・凡例に出す名前。 */
  const preset3dLabel = (value: string) =>
    value.startsWith("user:") ? (presets3d.items.find((p) => `user:${p.id}` === value)?.name ?? t("viewer3d.preset3d.deleted")) : value;
  // 使用中のプリセットが削除されても色は残るので、選択は変えずに「削除済み」と出す（「なし」にはしない）。
  const presetGone = presetName.startsWith("user:") && !presets3d.items.some((p) => `user:${p.id}` === presetName);

  // Ortho の各軸スライス位置（0..1）。
  const onOrthoChange = (axis: "x" | "y" | "z", val: number) => {
    const next = { ...orthoPos, [axis]: val };
    setOrthoPos(next);
    viewRef.current?.setOrthoPositions(next.x, next.y, next.z);
  };

  const onSelectLut = (lut: LutData | null) => {
    setLutName(lut ? lut.name : null);
    const view = viewRef.current;
    const cur = view?.getUserLut();
    if (view && cur && lut) {
      // VR プリセット・自作 LUT が効いているときに、組み込み LUT を選んだら、色だけ差し替える（不透明度・陰影はそのまま）。
      // LUT 設定を開くと、その色（なめらかな 8 帯）と、不透明度の折れ線がそのまま編集できる。
      const [lo, hi] = view.getScalarRange();
      view.setUserLut({ ...cur, palette: paletteFromLut(lut, lo, hi) });
      if (presetName !== "none") setPresetEdited(true);
      return;
    }
    // 「グレースケール（リセット）」（lut が null）は、プリセット・自作 LUT も含めて初期状態へ戻す（従来どおり）
    if (!lut) {
      setPresetName("none");
      setPresetEdited(false);
    }
    setUserLutName(null);
    view?.setColorLut(lut ? { r: lut.r, g: lut.g, b: lut.b } : null);
  };

  // 自作 LUT（詳細設定）。色帯が色、プロファイルが不透明度。VR プリセットは外れる。
  const onApplyUserLut = (lut: UserLut) => {
    // VR プリセットを選んでいるときは、その編集として扱う（プリセットの選択は保つ。陰影もプリセットのまま）
    if (presetName !== "none") setPresetEdited(true);
    else setUserLutName(lut.name);
    viewRef.current?.setUserLut(lut);
  };

  /** 詳細設定に渡す範囲とヒストグラム。範囲はボリュームのスカラー範囲（校正済み）、単位は凡例と同じ。 */
  const loadLutContext = async (): Promise<LutContext | null> => {
    const view = viewRef.current;
    if (!view) return null;
    const [lo0, hi0] = view.getScalarRange();
    const h = volumeId ? scaleHistogram(volumeHistogram(volumeId, 256), calScaleRef.current) : null;
    const lo = Math.min(lo0, h?.min ?? lo0);
    const hi = Math.max(hi0, h?.max ?? hi0);
    if (!(hi > lo)) return null;
    // 色の既定は適用中の組み込み LUT（無ければ Grayscale）
    let baseLut: LutData | null = null;
    if (lutName) {
      try {
        baseLut = await fetchLutData(lutName);
      } catch {
        baseLut = null;
      }
    }
    // 階調カーブのモード（MIP・MinIP・Ortho・Slab）は、いまの W/L をカーブの初期値にする（最初の編集で窓が置き換わらないように）
    const st = view.getState();
    const win = mode !== "VR" && st.width > 0 ? { lo: st.center - st.width / 2, hi: st.center + st.width / 2 } : null;
    return {
      lo,
      hi,
      window: win,
      unit: legendUnitText,
      histogram: h ?? { counts: [], min: lo, max: hi },
      slices: 1,
      baseLut,
    };
  };

  const onWlPreset = (value: string) => {
    const view = viewRef.current;
    if (!view) return;
    if (value === "default") {
      const wl = wlDefaultRef.current;
      view.setWindowLevel(wl.center, wl.width);
      setWlSource(wlDefaultSourceRef.current);
    } else {
      // 3D の値は校正値（SUV 校正済みなら SUV）なので、PT のプリセットもそのまま当てる。
      const p = presets.filter(isSetPreset).find((x) => x.key === value);
      if (p) {
        view.setWindowLevel(p.center, p.width);
        setWlSource({ origin: "user" });
      }
    }
  };

  const openCropSave = async (box: PatientBox) => {
    const source = cropSourceRef.current;
    if (!source) return;
    const instances = await fetchInstances(source.study.studyInstanceUid, source.series.seriesInstanceUid);
    setCropSave({ ...source, instances, box });
  };

  const onToggleClip = () => {
    const next = !clipOn;
    setClipOn(next);
    viewRef.current?.setClipEnabled(next);
  };

  const onResetView = () => {
    const view = viewRef.current;
    if (!view) return;
    // 視点＋コントラスト＋TF＋クリップを初期状態へ。
    view.resetView();
    const wl = wlDefaultRef.current;
    view.setWindowLevel(wl.center, wl.width);
    setWlSource(wlDefaultSourceRef.current);
    view.setColorLut(null);
    view.setOpacityPoints(null);
    view.setClipEnabled(false);
    setLutName(null);
    setUserLutName(null);
    setPresetName("none");
    setPresetEdited(false);
    setClipOn(false);
  };

  const onSetRotate = (m: "camera" | "actor") => {
    setRotateMode(m);
    viewRef.current?.setRotateMode(m);
  };

  // Representation State ダイアログからの適用: 幾何は view 側で反映済み。ここではモードと LUT を同期。
  const onApplyReprState = (patch: { mode: VtkRenderMode; lutName: string | null }) => {
    if (patch.mode !== mode) {
      setMode(patch.mode);
      setUserLutName(null);
      viewRef.current?.setMode(patch.mode);
      if (patch.mode === "ORTHO") viewRef.current?.setOrthoPositions(orthoPos.x, orthoPos.y, orthoPos.z);
    }
    if (patch.lutName !== lutName) {
      if (!patch.lutName) {
        onSelectLut(null);
      } else {
        fetchLutData(patch.lutName)
          .then((d) => onSelectLut(d))
          .catch(() => {
            /* ignore */
          });
      }
    }
  };

  const busy = phase === "loading" || phase === "idle";

  return (
    <div style={root}>
      <div style={header}>
        {/* 狭幅では別ウィンドウではなく同一タブの hash 遷移で来るので、戻る導線を出す。 */}
        {narrow && (
          <button
            style={backBtn}
            onClick={() => window.history.back()}
            aria-label={t("mobile.back")}
            data-testid="viewer3d-back"
          >
            ‹
          </button>
        )}
        <span style={hTitle}>{t("main.toolbar.viewer3d")}</span>
        {title && <span style={hSeries}>{title}</span>}
        {renderKind === "software" && (
          <button
            style={softwareBadge}
            onClick={() => requestOpenSettings("renderEnv")}
            title={t("viewer3d.softwareBadgeHint")}
            data-testid="viewer3d-software-badge"
          >
            ⚠ {t("viewer3d.softwareBadge")}
          </button>
        )}
        <VolumeDepthChip note={depthNote} style={tiltChip} />
        {tilt !== null && (
          <span style={tiltChip} title={t("mpr.tiltCorrectedHint")}>
            {t("mpr.tiltCorrected", { deg: tilt.toFixed(1) })}
          </span>
        )}
        {pluginView && (
          <span style={pluginBadge} data-testid="viewer3d-plugin-view-badge" data-away={pluginView.away ? "1" : "0"} data-error={pluginView.error ? "1" : "0"}>
            🧩 {t("viewer3d.pluginView.badge", { plugin: pluginView.view.provenance.pluginName, title: pluginView.view.provenance.title ?? "" })}
            {pluginView.away && <span style={pluginBadgeWarn}> · {t("viewer3d.pluginView.away")}</span>}
            {pluginView.error && <span style={pluginBadgeErr}> · {t("viewer3d.pluginView.rejected", { reason: pluginView.error })}</span>}
            {cinematicOpen && (pluginView.view.clipPlanes?.length ?? 0) > 0 && (
              <span style={pluginBadgeWarn}> · {t("viewer3d.pluginView.cinematicNote")}</span>
            )}
            <button
              style={pluginBadgeBtn}
              onClick={() => applyPluginView({ ...pluginView.view, seq: (appliedSeqRef.current ?? pluginView.view.seq) })}
              title={t("viewer3d.pluginView.restoreHint")}
              data-testid="viewer3d-plugin-view-restore"
            >
              {t("viewer3d.pluginView.restore")}
            </button>
            <button style={pluginBadgeBtn} onClick={onClearPluginView} title={t("viewer3d.pluginView.clearHint")} data-testid="viewer3d-plugin-view-clear">
              ×
            </button>
          </span>
        )}
        {narrow && phase === "ready" && (
          <button
            style={panelOpenBtn}
            onClick={() => setPanelOpen(true)}
            data-testid="viewer3d-panel-open"
          >
            {t("viewer3d.panel")}
          </button>
        )}
      </div>
      <ManualSpacingBanner />
      {phase === "ready" && (
        <Viewer3DMenuBar
          onOpenCinematic={() => setCinematicOpen(true)}
          presetShading={presetShading}
          onTogglePresetShading={onTogglePresetShading}
          onOpenSmoothing={() => setSmoothingOpen(true)}
          onOpenReprState={() => setReprOpen(true)}
          rotateMode={rotateMode}
          onSetRotate={onSetRotate}
        />
      )}
      {phase === "ready" && phaseDir && <Viewer3DPhaseBar
        registration={phaseReg}
          director={phaseDir}
          sources={phaseSources}
          defaultFps={phaseFps}
          movie={{
            capture: async () => (await viewRef.current?.captureFrame({ maxLongSide: 2048 })) ?? null,
            encode: encodeFramesMp4,
            save: async (mp4) => {
              const d = desktop();
              if (d?.saveFile) {
                const r = await d.saveFile({ defaultName: "3d-phases.mp4", bytes: mp4, filters: [{ name: "MP4", extensions: ["mp4"] }] });
                return { ok: r.ok };
              }
              downloadBytes(mp4, "3d-phases.mp4", "video/mp4");
              return { ok: true };
            },
            block: pathTraceOn ? t("viewer3d.phase.export.pathTrace") : null,
          }}
        />}
      {phase === "ready" && !phaseDir && phaseUnavailable && phaseSources.length >= 2 && (
        <div data-testid="viewer3d-phase-unavailable" style={{ padding: "3px 12px", background: "#101418", borderBottom: "1px solid #23292f", color: "#9aa4b2", fontSize: 12 }}>
          {t(`viewer3d.phase.unavailable.${phaseUnavailable}`)}
        </div>
      )}
      <div style={bodyWrap}>
        <div style={body}>
          <div
            ref={vpRef}
            data-testid="viewer3d-view"
            style={vpEl}
            onContextMenu={(e) => e.preventDefault()}
            onDoubleClick={(e) => {
              // Slab: ダブルクリックした構造（MIP=最大/MinIP=最小の深さ）を回転中心＝スラブ中心に。
              if (mode !== "SLAB" || measureMode || pointMode || !viewRef.current) return;
              const r = e.currentTarget.getBoundingClientRect();
              viewRef.current.pickSlabCenterAt(e.clientX - r.left, e.clientY - r.top, r.width, r.height);
            }}
          />
          {phase === "ready" && mode === "SURFACE" && <SurfaceModeHint />}
          {segConfirm && (
            <CutSegConfirmDialog
              cuts={segConfirm.cuts}
              volumeMl={segConfirm.ml}
              busy={segConfirm.busy}
              onDecline={() => {
                desktop()?.viewerCmdResult?.(segConfirm.reqId, { ok: false, error: "declined" });
                setSegConfirm(null);
              }}
              onSave={() => {
                const sc = segConfirm;
                const ctl = volumeCutRef.current;
                const sg = segCtxRef.current;
                setSegConfirm({ ...sc, busy: true });
                void (async () => {
                  let reply: { ok: boolean; error?: string; data?: unknown } = { ok: false, error: "viewer-failed" };
                  try {
                    if (ctl && sg) {
                      const r = await saveCutSeg(sg, ctl);
                      reply = r.ok ? { ok: true, data: { seriesInstanceUid: r.seriesInstanceUid, foregroundVoxels: r.foregroundVoxels, slices: r.slices, segments: 1 } } : { ok: false, error: r.reason };
                    }
                  } finally {
                    desktop()?.viewerCmdResult?.(sc.reqId, reply);
                    setSegConfirm(null);
                  }
                })();
              }}
            />
          )}
          {phase === "ready" && mode === "SLAB" && (
            // 平行投影では回転中心（焦点）が常に画面中央に写るので、中央に十字で示す。
            <div style={centerMark} data-testid="viewer3d-slab-center-mark" aria-hidden />
          )}
          {phase === "ready" && viewRef.current && (
            <ViewInfoOverlay view={viewRef.current} lutName={userLutName ?? (presetName !== "none" ? preset3dLabel(presetName) : lutName)} />
          )}
          {phase === "ready" && (pendingCal || calMsg) && (
            <div
              data-testid="viewer3d-cal-changed"
              style={{ position: "absolute", top: 8, left: "50%", transform: "translateX(-50%)", zIndex: 5, display: "flex", gap: 8, alignItems: "center", padding: "4px 10px", borderRadius: 4, fontSize: 12, color: "#fff", background: "rgba(255,105,0,0.9)" }}
            >
              {pendingCal ? (
                <>
                  <span>
                    {t("viewer3d.calChanged", { to: pendingCal.cal ? pendingCal.cal.unit : t("viewer3d.calNone") })}
                    {!pendingCal.canApply && ` ${t("viewer3d.calReopen")}`}
                  </span>
                  {pendingCal.canApply && (
                    <button data-testid="viewer3d-cal-reload" disabled={calBusy} onClick={() => void applyCalSync(pendingCal.cal)}>
                      {calBusy ? t("viewer3d.calApplying") : t("viewer3d.calReload")}
                    </button>
                  )}
                </>
              ) : (
                <>
                  <span data-testid="viewer3d-cal-result">{calMsg}</span>
                  <button onClick={() => setCalMsg("")}>{t("common.close")}</button>
                </>
              )}
            </div>
          )}
          {phase === "ready" && calNote && (
            <div
              data-testid="viewer3d-cal-note"
              style={{ position: "absolute", top: 8, right: 8, padding: "2px 8px", borderRadius: 4, fontSize: 12, color: "#ddd", background: "rgba(0,0,0,0.55)", pointerEvents: "none" }}
            >
              {t("viewer3d.calNote", { unit: calNote })}
            </div>
          )}
          {phase === "ready" && viewRef.current && (
            <Viewer3DCinematicOverlay
              view={viewRef.current}
              active={pathTraceOn && mode === "VR"}
              renderKind={renderKind}
              quality={renderQuality}
              gpuMemoryMb={gpuMemoryMb}
              onCancel={() => setPathTraceOn(false)}
              dataVersion={volumeCutState?.version}
            />
          )}
          {phase === "ready" && viewRef.current && (
            <Viewer3DMeasureOverlay view={viewRef.current} active={measureMode} mode={mode} />
          )}
          {phase === "ready" && viewRef.current && (
            <Viewer3DPointOverlay view={viewRef.current} active={pointMode} mode={mode} refPoints={refPoints} />
          )}
          {phase === "ready" && viewRef.current && cutTargetId && (
            <Viewer3DCutOverlay
              view={viewRef.current}
              targetId={cutTargetId}
              onDone={() => setCutTargetId(null)}
            />
          )}
          {phase === "ready" && viewRef.current && volumeCut && volumeCutOn && volumeCuttable(mode) && (
            <Viewer3DCutOverlay view={viewRef.current} volume={volumeCut} onDone={() => setVolumeCutOn(false)} />
          )}
          {import.meta.env.DEV && phase === "ready" && viewRef.current && boneRemoval && boneClick && volumeCuttable(mode) && (
            <Viewer3DBoneClickOverlay view={viewRef.current} mode={mode} controller={boneRemoval} kind={boneClick} onDone={endBoneClick} />
          )}
          {phase === "ready" && boneRemoved && (
            <div style={boneBadge} data-testid="viewer3d-bone-badge">
              <strong>{t("bone.badge")}</strong>
              <div style={boneBadgeNote}>{t("bone.note")}</div>
              <div style={boneBadgeNote}>{t("bone.caveat")}</div>
            </div>
          )}
          {phase === "ready" && viewRef.current && analyzeTarget && volumeId && seriesRef.current && (
            <CenterlineDialog
              view={viewRef.current}
              objectId={analyzeTarget.id}
              volumeId={volumeId}
              geom={sceneGeom}
              studyUid={seriesRef.current.studyUid}
              seriesUid={seriesRef.current.seriesUid}
              seriesDesc={seriesRef.current.seriesDesc}
              modality={modalityRef.current}
              onClose={() => setAnalyzeTarget(null)}
            />
          )}
          {phase === "ready" && viewRef.current && legendOn && (
            <ColorLegend
              view={viewRef.current}
              lutName={lutName}
              unit={legendUnitText}
              corner="tr"
              onClose={() => setLegendOn(false)}
            />
          )}
          {phase === "ready" && repairTarget && (
            <MeshRepairDialog objectId={repairTarget.id} onClose={() => setRepairTarget(null)} />
          )}
          {phase === "ready" && qualityTarget && (
            <MeshQualityDialog objectId={qualityTarget} deps={meshQualityDeps} onClose={() => setQualityTarget(null)} />
          )}
          {phase !== "ready" && (
            <div style={overlay}>
              <div style={overlayBox}>
                {busy ? t("viewer3d.loading") : message}
                {phase === "error" && (
                  <div style={{ marginTop: 12 }}>
                    <button style={modeBtn} onClick={retry} data-testid="viewer3d-retry">
                      {t("viewer3d.retry")}
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
        {/*
         * 狭幅では固定幅 240px の右パネルが画像を潰すのでドロワーにする
         * （fw/mobile-ui-design.md §4.2）。中身は共通で、器だけ差し替える。
         */}
        {phase === "ready" && (!narrow || panelOpen) && (
          <>
            {narrow && <div style={panelScrim} onClick={() => setPanelOpen(false)} />}
          <div style={narrow ? panelDrawer : panel}>
            {narrow && (
              <button
                style={panelCloseBtn}
                onClick={() => setPanelOpen(false)}
                aria-label={t("common.close")}
                data-testid="viewer3d-panel-close"
              >
                ✕
              </button>
            )}
            <div style={panelSection}>
              <div style={panelLabel}>{t("viewer3d.mode")}</div>
              <div style={modeRow}>
                {MODES.map((m) => (
                  <button
                    key={m}
                    style={mode === m ? modeBtnActive : modeBtn}
                    onClick={() => onMode(m)}
                    aria-pressed={mode === m}
                    data-testid={`viewer3d-mode-${m.toLowerCase()}`}
                  >
                    {t(`viewer3d.mode.${m.toLowerCase()}`)}
                  </button>
                ))}
              </div>
            </div>

            {mode === "VR" && (
              <div style={panelSection}>
                <div style={panelLabel}>{t("viewer3d.preset")}</div>
                <select data-testid="viewer3d-vr-preset" style={select} value={presetName} onChange={(e) => onPreset(e.target.value)}>
                  <option value="none">{t("viewer3d.presetNone")}</option>
                  {presetGone && (
                    <option value={presetName} disabled>
                      {t("viewer3d.preset3d.deleted")}
                    </option>
                  )}
                  {presetsForModality(modalityRef.current).map((n) => (
                    <option key={n} value={n}>
                      {n.replace(/_/g, " ")}
                      {n === presetName && presetEdited ? t("viewer3d.presetEdited") : ""}
                    </option>
                  ))}
                  {(() => {
                    const arranged = arrangePresets3d(presets3d.items, modalityRef.current);
                    const option = (p: Preset3d) => (
                      <option key={p.id} value={`user:${p.id}`}>
                        {p.name}
                        {`user:${p.id}` === presetName && presetEdited ? t("viewer3d.presetEdited") : ""}
                      </option>
                    );
                    return (
                      <>
                        {arranged.groups.map((g) => (
                          <optgroup key={g.group} label={g.group ? t("viewer3d.preset3d.userGroup", { group: g.group }) : t("viewer3d.preset3d.user")}>
                            {g.items.map(option)}
                          </optgroup>
                        ))}
                        {arranged.other.length > 0 && <optgroup label={t("viewer3d.preset3d.other")}>{arranged.other.map(option)}</optgroup>}
                      </>
                    );
                  })()}
                </select>
                <div style={{ display: "flex", gap: 4, marginTop: 4, flexWrap: "wrap" }}>
                  <button
                    style={preset3dBtn}
                    onClick={() => {
                      if (viewRef.current?.getUserLut()) {
                        setPreset3dNote("");
                        setPreset3dDialog("save");
                      } else setPreset3dNote(t("viewer3d.preset3d.noLut"));
                    }}
                    data-testid="viewer3d-preset-save"
                  >
                    {t("viewer3d.preset3d.saveCurrent")}
                  </button>
                  <button style={preset3dBtn} onClick={() => setPreset3dDialog("manage")} data-testid="viewer3d-preset-manage">
                    {t("viewer3d.preset3d.manage")}
                  </button>
                </div>
                {preset3dNote && (
                  <div style={{ fontSize: 11, color: "#9aa6b2", marginTop: 4 }} data-testid="viewer3d-preset-note">
                    {preset3dNote}
                  </div>
                )}
              </div>
            )}

            <div style={panelSection}>
              <div style={panelLabel}>{t("viewer3d.snap")}</div>
              <div style={modeRow}>
                {(["AX", "COR", "SAG"] as const).map((k) => (
                  <button
                    key={k}
                    style={modeBtn}
                    onClick={() => viewRef.current?.snapOrientation(k, snapFlip)}
                    title={t(`viewer3d.snap.${k.toLowerCase()}.title`)}
                    data-testid={`viewer3d-snap-${k.toLowerCase()}`}
                  >
                    {t(`viewer3d.snap.${k.toLowerCase()}`)}
                  </button>
                ))}
                <button
                  style={snapFlip ? modeBtnActive : modeBtn}
                  onClick={() => setSnapFlip((v) => !v)}
                  title={t("viewer3d.snap.flip.title")}
                  aria-pressed={snapFlip}
                  data-testid="viewer3d-snap-flip"
                >
                  {t("viewer3d.snap.flip")}
                </button>
              </div>
            </div>

            {mode === "SLAB" && (
              <SlabPanel
                view={viewRef.current}
                styles={{
                  section: panelSection,
                  label: panelLabel,
                  row: orthoRow,
                  btn: modeBtn,
                  btnActive: modeBtnActive,
                  select,
                }}
              />
            )}

            {fusion.shared && (
              <div style={panelSection}>
                <FusionBar
                  fusion={fusion}
                  prefix="viewer3d"
                  note={mode !== "ORTHO"
                    ? t("viewer3d.fusion.orthoOnly")
                    : fusion.content
                      ? t("viewer3d.fusion.window", {
                        lower: Number((fusion.content.window.center - fusion.content.window.width / 2).toPrecision(5)),
                        upper: Number((fusion.content.window.center + fusion.content.window.width / 2).toPrecision(5)),
                        unit: fusion.unit || t("mpr.fusion.unitUnknown"),
                      })
                      : null}
                />
              </div>
            )}

            {mode === "ORTHO" && (
              <div style={panelSection}>
                <div style={panelLabel}>{t("viewer3d.orthoPos")}</div>
                {(["x", "y", "z"] as const).map((ax) => (
                  <div key={ax} style={orthoRow}>
                    <span style={orthoAxis}>{ax.toUpperCase()}</span>
                    <input
                      type="range"
                      data-testid={`viewer3d-ortho-${ax}`}
                      min={0}
                      max={100}
                      value={Math.round(orthoPos[ax] * 100)}
                      onChange={(e) => onOrthoChange(ax, Number(e.target.value) / 100)}
                      style={{ flex: 1, minWidth: 0 }}
                    />
                  </div>
                ))}
              </div>
            )}

            {mode !== "SURFACE" && (
            <div style={panelSection}>
              <div style={panelLabel}>{mode === "VR" ? t("viewer3d.wlPresetVr") : t("viewer2d.wl.preset")}</div>
              <select data-testid="viewer3d-wl-preset" style={select} defaultValue="default" onChange={(e) => onWlPreset(e.target.value)}>
                <option value="default">{t("viewer3d.wl.default")}</option>
                {wlPresetsForModality(presets, modalityRef.current ?? undefined).filter(isSetPreset).map((p) => (
                  <option key={p.key} value={p.key}>
                    {presetLabel(p, t)}
                  </option>
                ))}
              </select>
              <div
                data-testid="viewer3d-wl-origin"
                data-origin={wlSource.origin}
                data-reason={wlSource.reason ?? ""}
                style={{ fontSize: 11, opacity: 0.75, marginTop: 4 }}
                title={
                  wlSource.reason
                    ? t("wlSource.fallbackDetail", {
                        center: fmtValue(wlSource.dicom?.center ?? 0),
                        width: fmtValue(wlSource.dicom?.width ?? 0),
                        min: fmtValue(wlSource.data?.lo ?? 0),
                        max: fmtValue(wlSource.data?.hi ?? 0),
                      })
                    : undefined
                }
              >
                {t("wlSource.label")}: {t(windowSourceLabelKey(wlSource))}
                {/* 色の LUT・VR プリセットの間は当たらない。VOI LUT は窓を変えると線形になる。 */}
                {toneName && !lutName && !userLutName && presetName === "none" && (toneName === "SIGMOID" || wlSource.origin === "header") && (
                  <span data-testid="viewer3d-voi-tone">{" · "}{toneName}</span>
                )}
              </div>
            </div>
            )}

            {mode !== "SURFACE" && (
            <div style={panelSection}>
              <div style={panelLabel}>{t("viewer3d.transfer")}</div>
              <button data-testid="viewer3d-lut-button" style={resetBtn} onClick={() => setLutOpen("presets")}>
                {t("viewer3d.lut")}
                {userLutName ? `: ${userLutName}` : presetName !== "none" ? `: ${preset3dLabel(presetName)}` : lutName ? `: ${lutName.replace(/_/g, " ")}` : ""}
              </button>
              <button data-testid="viewer3d-opacity-curve-button" style={resetBtn} onClick={() => setLutOpen("advanced")}>
                {mode === "VR" ? t("viewer3d.opacityCurveBtn") : t("viewer3d.toneCurveBtn")}
              </button>
            </div>
            )}

            <div style={panelSection}>
              <div style={panelLabel}>{t("viewer3d.clip")}</div>
              <button style={clipOn ? modeBtnActive : resetBtn} onClick={onToggleClip} data-testid="viewer3d-clip-toggle">
                {clipOn ? t("viewer3d.clipOnBtn") : t("viewer3d.clipOffBtn")}
              </button>
              {clipOn && <div style={hint}>{t("viewer3d.clipDragHint")}</div>}
              {clipOn && viewRef.current && (
                <ClipBoxPanel
                  view={viewRef.current}
                  point={refPoints.points.find((p) => p.uid === refPoints.selected)?.lps ?? null}
                  points={refPoints.points.filter((p) => p.visible).map((p) => p.lps)}
                  saved={savedBoxes}
                  onSave={cropSourceRef.current ? openCropSave : null}
                />
              )}
              {volumeCut && (
                <Viewer3DVolumeCutPanel
                  controller={volumeCut}
                  usable={volumeCuttable(mode)}
                  seg={segCtx}
                  active={volumeCutOn}
                  onToggle={() => {
                    setBoneClick(null);
                    setPointMode(false);
                    setMeasureMode(false);
                                    setCutTargetId(null);
                    setVolumeCutOn((v) => !v);
                  }}
                />
              )}
              {/* 研究中の機能。頸部の骨が残り、血管を残せる方式が決まるまで配布版には出さない */}
              {import.meta.env.DEV && boneRemoval && (
                <Viewer3DBoneRemovalPanel controller={boneRemoval} modeUsable={volumeCuttable(mode)} click={boneClick} onClickMode={onBoneClickMode} />
              )}
            </div>

            {pluginView?.view.clipPlanes && pluginView.view.clipPlanes.length > 0 && (
              <div style={panelSection} data-testid="viewer3d-plugin-clip">
                <div style={panelLabel}>{t("viewer3d.pluginView.clipPlanes")}</div>
                {pluginView.view.clipPlanes.map((pl, i) => (
                  <label key={i} style={hint} data-testid={`viewer3d-plugin-clip-row-${i}`}>
                    <input
                      type="checkbox"
                      checked={pluginView.clipEnabled[i] !== false}
                      onChange={(e) => onTogglePluginClip(i, e.target.checked)}
                      data-testid="viewer3d-plugin-clip-toggle"
                    />{" "}
                    {pl.label ?? t("viewer3d.pluginView.clipPlane", { n: String(i + 1) })} ({pl.normal.map((x) => x.toFixed(2)).join(", ")})
                  </label>
                ))}
                <button
                  style={resetBtn}
                  onClick={() => {
                    const off = pluginView.view.clipPlanes!.map(() => false);
                    pushClipPlanes(pluginView.view.clipPlanes!, off);
                    setPluginView({ ...pluginView, clipEnabled: off });
                  }}
                >
                  {t("viewer3d.pluginView.allOff")}
                </button>
              </div>
            )}

            <div style={panelSection}>
              <button data-testid="viewer3d-reset-view" style={resetBtn} onClick={onResetView}>
                {t("viewer3d.resetView")}
              </button>
              <button style={resetBtn} onClick={() => setLegendOn((v) => !v)}>
                {legendOn ? t("legend.hide") : t("legend.show")}
              </button>
              {/*
               * Cinematic / パストレーサは狭幅では出さない（fw/mobile-ui-design.md §4.2）。
               * どちらも既定 OFF の opt-in で、`viewer/cinematicPathTracer.ts` に
               * 「standalone(Electron) 前提」と明記されている重い機能。
               */}
              {!narrow && mode === "VR" && (
                <button
                  style={pathTraceOn ? modeBtnActive : resetBtn}
                  title={t("cine2.hint")}
                  data-testid="viewer3d-cinematic-toggle"
                  onClick={() => setPathTraceOn((v) => !v)}
                >
                  {pathTraceOn ? t("cine2.stop") : t("cine2.start")}
                </button>
              )}
              {!narrow && mode === "VR" && <LabelColoringSection cinematicOn={pathTraceOn} />}
            </div>

            <div style={panelSection}>
              <SceneObjectPanel
                pointSection={<RefPointSection refPoints={refPoints} active={pointMode} onToggle={togglePoint} />}
                geom={sceneGeom}
                sopToK={sopToK}
                imageFrameOfReferenceUid={imageForUid}
                onStartCut={startCut}
                onCreateSurface={() => setSurfaceOpen(true)}
                onCutByRoi={cutByRoi}
                cutByRoiState={{ usable: !!volumeCut && volumeCuttable(mode), busy: volumeCutState?.progress != null }}
                onAnalyzeCenterline={analyzeCenterline}
                onRepairMesh={(id, name) => setRepairTarget({ id, name })}
                onMeshQuality={setQualityTarget}
                measureMode={measureMode}
                onToggleMeasure={toggleMeasure}
                onOpenVirtualEndo={openCenterlineInVirtualEndo}
                studyUid={seriesRef.current?.studyUid}
                seriesUid={seriesRef.current?.seriesUid}
                ctxC={seriesRef.current?.c}
                ctxT={seriesRef.current?.t}
                isDemo={isDemo}
              />
            </div>

            <div style={hint}>{t("viewer3d.navHint")}</div>
          </div>
          </>
        )}
      </div>
      {lutOpen && (
        <LutDialog
          currentLutName={lutName}
          onSelect={onSelectLut}
          onClose={() => setLutOpen(false)}
          initialTab={lutOpen}
          advanced={{
            // VR は不透明度カーブ。MIP・MinIP・Ortho・Slab は不透明度を持たないので階調カーブ（2D と同じ）
            mode: mode === "VR" ? "opacity" : "tone",
            // 開いただけでは見え方を変えない（適用中の LUT・プリセットを、既定の白い階調で上書きしない）。
            applyOnOpen: false,
            canSeries: false,
            loadContext: loadLutContext,
            roi: createLutRoiSource3d(() => {
              const image = viewRef.current?.getSceneParts().imageData;
              if (!image) return null;
              const scalars = image.getPointData?.()?.getScalars?.();
              // 値は切り取り前の配列（換算済みなので、校正の係数は掛け直さない）。
              const data = (volumeCutRef.current?.uncutData() ?? scalars?.getData?.()) as ArrayLike<number> | undefined;
              const geom = geomFromImageData(image);
              return data && geom ? { scalars: data, geom, unit: legendUnitRef.current } : null;
            }),
            onApplyUserLut: onApplyUserLut,
            // いま効いている LUT（VR プリセットでも自作 LUT でも）から編集を続ける
            current: viewRef.current?.getUserLut() ?? null,
          }}
        />
      )}
      {preset3dDialog && viewRef.current && (
        <Preset3dDialog
          view={viewRef.current}
          modality={modalityRef.current}
          mode={preset3dDialog}
          onClose={() => setPreset3dDialog(null)}
          onSaved={(p) => {
            // いま画面にあるものを保存したので、見え方は変えず選択だけ合わせる
            presets3d.reload();
            setPresetName(`user:${p.id}`);
            setPresetEdited(false);
            setUserLutName(null);
            setLutName(null);
          }}
        />
      )}
      {cinematicOpen && viewRef.current && (
        <CinematicSettingsDialog view={viewRef.current} onClose={() => setCinematicOpen(false)} />
      )}
      {surfaceOpen && viewRef.current && (() => {
        const deps = surfaceDepsFor(viewRef.current, legendUnitRef.current);
        const src = deps.getSource();
        if (!src) return null;
        const st = viewRef.current.getState();
        const bpe = (src.data as unknown as { BYTES_PER_ELEMENT?: number }).BYTES_PER_ELEMENT ?? 4;
        return (
          <ThresholdSurfaceDialog
            geom={src.geom}
            initial={defaultThresholds(st.center, st.width, src.range)}
            range={src.range}
            unit={src.unit}
            memory={surfaceFits(src.data.length, bpe, deps.budgetMb)}
            onCreate={(rows, opts, onProgress) => createThresholdSurfaces(deps, rows, opts, onProgress)}
            onAbort={abortSurfaceCreation}
            onClose={() => setSurfaceOpen(false)}
          />
        );
      })()}
      {smoothingOpen && viewRef.current && <SmoothingDialog view={viewRef.current} onClose={() => setSmoothingOpen(false)} />}
      {reprOpen && viewRef.current && (
        <RepresentationStateDialog
          view={viewRef.current}
          lutName={lutName}
          onApplied={onApplyReprState}
          onClose={() => setReprOpen(false)}
        />
      )}
      {cropSave && (
        <ResampleDialog
          study={cropSave.study}
          series={cropSave.series}
          instances={cropSave.instances}
          mode={cropSave.mode}
          c={cropSave.c}
          t={cropSave.t}
          initialBox={cropSave.box}
          onClose={() => setCropSave(null)}
        />
      )}
    </div>
  );
}

// ── styles ────────────────────────────────────────────────────
const root: React.CSSProperties = {
  position: "fixed",
  inset: 0,
  display: "flex",
  flexDirection: "column",
  background: "#000",
  color: "#e6eaee",
  fontFamily: "system-ui, sans-serif",
};
const header: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 12,
  padding: "6px 12px",
  background: "#14181c",
  borderBottom: "1px solid #23292f",
  fontSize: 13,
};
const hTitle: React.CSSProperties = { fontWeight: 600 };
const hSeries: React.CSSProperties = { color: "#9aa6b2" };
const tiltChip: React.CSSProperties = {
  marginLeft: "auto",
  fontSize: 11,
  color: "#ffd27a",
  border: "1px solid #5a4a2a",
  background: "#2a220f",
  borderRadius: 4,
  padding: "1px 7px",
};
// ソフトウェア描画の印。tiltChip と同じ警告色。押せる（設定＞描画環境を開く）。
const softwareBadge: React.CSSProperties = {
  ...tiltChip,
  marginLeft: 8,
  cursor: "pointer",
};
const pluginBadge: React.CSSProperties = {
  ...tiltChip,
  marginLeft: 8,
  display: "inline-flex",
  alignItems: "center",
  gap: 4,
};
const pluginBadgeWarn: React.CSSProperties = { color: "#e0b050" };
const pluginBadgeErr: React.CSSProperties = { color: "#e07070" };
const pluginBadgeBtn: React.CSSProperties = {
  marginLeft: 6,
  background: "transparent",
  color: "inherit",
  border: "1px solid rgba(255,255,255,.3)",
  borderRadius: 4,
  padding: "0 6px",
  cursor: "pointer",
  font: "inherit",
};
const bodyWrap: React.CSSProperties = { position: "relative", flex: 1, display: "flex", minHeight: 0 };
const body: React.CSSProperties = { position: "relative", flex: 1, minWidth: 0 };
// touchAction: none — 無いとタッチ端末で回転/ピンチがページスクロールに奪われる
// （`fw/mobile-ui-design.md` §3.3）。実際の回転/ピンチは vtk.js の interactor が処理する。
const vpEl: React.CSSProperties = { position: "absolute", inset: 0, touchAction: "none" };
// Slab の回転中心マーカー（画面中央の十字）。操作を邪魔しないよう pointerEvents なし。
const centerMark: React.CSSProperties = {
  position: "absolute",
  left: "50%",
  top: "50%",
  width: 18,
  height: 18,
  marginLeft: -9,
  marginTop: -9,
  pointerEvents: "none",
  zIndex: 4,
  background:
    "linear-gradient(#ffcc33,#ffcc33) center/2px 100% no-repeat, linear-gradient(#ffcc33,#ffcc33) center/100% 2px no-repeat",
  opacity: 0.85,
};
const panel: React.CSSProperties = {
  width: 240,
  flexShrink: 0,
  borderLeft: "1px solid #23292f",
  background: "#0d1013",
  padding: "12px 14px",
  display: "flex",
  flexDirection: "column",
  gap: 16,
  overflowY: "auto",
};
/** 狭幅時: 右からせり上がるドロワー（中身は `panel` と同じ）。 */
const panelDrawer: React.CSSProperties = {
  ...panel,
  position: "absolute",
  top: 0,
  right: 0,
  bottom: 0,
  zIndex: 60,
  width: "min(300px, 88%)",
  paddingTop: 40, // 閉じるボタンぶん
  boxShadow: "-8px 0 24px rgba(0,0,0,0.5)",
};
const panelScrim: React.CSSProperties = {
  position: "absolute",
  inset: 0,
  zIndex: 55,
  background: "rgba(0,0,0,0.5)",
};
const panelCloseBtn: React.CSSProperties = {
  position: "absolute",
  top: 4,
  right: 6,
  minWidth: 44,
  minHeight: 36,
  border: "none",
  background: "transparent",
  color: "#9aa6b2",
  fontSize: 15,
  cursor: "pointer",
};
const backBtn: React.CSSProperties = {
  minWidth: 36,
  minHeight: 36,
  border: "none",
  background: "transparent",
  color: "#e6eaee",
  fontSize: 22,
  lineHeight: 1,
  cursor: "pointer",
};
const panelOpenBtn: React.CSSProperties = {
  marginLeft: "auto",
  minHeight: 36,
  padding: "0 12px",
  border: "1px solid #2c343b",
  borderRadius: 8,
  background: "transparent",
  color: "#c7d0d8",
  fontSize: 12,
  cursor: "pointer",
};
const panelSection: React.CSSProperties = { display: "flex", flexDirection: "column", gap: 6 };
const panelLabel: React.CSSProperties = {
  fontSize: 11,
  fontWeight: 600,
  color: "#7f8b96",
  textTransform: "uppercase",
  letterSpacing: 0.4,
};
const modeRow: React.CSSProperties = { display: "flex", gap: 4 };
const orthoRow: React.CSSProperties = { display: "flex", alignItems: "center", gap: 8 };
const orthoAxis: React.CSSProperties = { width: 14, fontSize: 12, color: "#9aa6b2", flexShrink: 0 };
const modeBtn: React.CSSProperties = {
  flex: 1,
  padding: "6px 4px",
  background: "#1b2126",
  color: "#c7d0d8",
  border: "1px solid #2c343b",
  borderRadius: 5,
  cursor: "pointer",
  fontSize: 12,
};
const modeBtnActive: React.CSSProperties = {
  ...modeBtn,
  background: "#0b5cad",
  color: "#fff",
  border: "1px solid #0b5cad",
};
const select: React.CSSProperties = {
  background: "#1b2126",
  color: "#e6eaee",
  border: "1px solid #2c343b",
  borderRadius: 5,
  fontSize: 12,
  padding: "5px 6px",
};
const resetBtn: React.CSSProperties = {
  padding: "7px 10px",
  background: "#1b2126",
  color: "#e6eaee",
  border: "1px solid #2c343b",
  borderRadius: 5,
  cursor: "pointer",
  fontSize: 12,
};
const hint: React.CSSProperties = {
  marginTop: "auto",
  fontSize: 11,
  color: "#5a6672",
  lineHeight: 1.5,
};
const overlay: React.CSSProperties = {
  position: "absolute",
  inset: 0,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  background: "rgba(0,0,0,0.55)",
};
const overlayBox: React.CSSProperties = {
  padding: "10px 18px",
  background: "#1b2126",
  border: "1px solid #2c343b",
  borderRadius: 8,
  fontSize: 13,
  maxWidth: "80%",
  textAlign: "center",
};

// 「骨を除いた表示」の札。左上の表示情報（ViewInfoOverlay）と重ならないように上の中央に置く。
const boneBadge: React.CSSProperties = {
  position: "absolute",
  top: 36,
  left: "50%",
  transform: "translateX(-50%)",
  zIndex: 18,
  maxWidth: "60%",
  padding: "4px 10px",
  borderRadius: 4,
  fontSize: 12,
  textAlign: "center",
  color: "#ffd27a",
  border: "1px solid #5a4a2a",
  background: "rgba(42,34,15,0.92)",
  pointerEvents: "none",
};
const boneBadgeNote: React.CSSProperties = { fontSize: 10, color: "#e6dcc4", lineHeight: 1.4 };

const preset3dBtn: React.CSSProperties = { padding: "3px 8px", background: "#1b2126", color: "#e6eaee", border: "1px solid #2c343b", borderRadius: 5, cursor: "pointer", fontSize: 11 };
