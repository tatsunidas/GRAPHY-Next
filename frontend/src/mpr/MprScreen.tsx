/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * MPR ウィンドウ（P1）。1×3（AX | SAG | COR）で VolumeViewport を表示する。
 *
 * 起動: MainScreen が選択スタディ/シリーズを `localStorage("graphy-mpr-ctx")` に書き、
 * desktop=`openViewer("mpr")` / web=`window.open("#mpr")` で本画面（`App` の #mpr ルート）を開く。
 * ボリューム構築・チルト補正・ビューポート配線は `viewer/mpr.ts`。
 */
import type { ToneRender } from "../viewer/toneCurve";
import { volumeToneOf } from "../viewer/volumeTone";
import { fmtValue } from "../viewer/valueScaleBar";
import { getWindowSource, WINDOW_SOURCE_EVENT, windowSourceLabelKey, type WindowSourceState } from "../viewer/windowSource";
import { observeResize } from "./mprResize";
import { installDebugApi, publishMprControl } from "../viewer/debugApi";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, useMemo } from "react";
import { MIN_SLAB_MM, finestVoxelMm, tooFineForVolumeRendering } from "../viewer/volumeScale";
import { RenderingEngine, Enums } from "@cornerstonejs/core";
import {
  fetchSeries,
  fetchInstances,
  fetchSeriesLayout,
  prefetchSeries,
  type AppStatus,
  type Study,
  type Series,
} from "../api";
import { ensureCornerstoneInitialized } from "../viewer/cornerstoneSetup";
import { getAppliedVolumeMaxMb, isCacheSizeExceeded } from "../viewer/volumeMemory";
import { confirmVolumeMemory } from "../viewer/volumeMemoryGuard";
import { rangedStackIds } from "../viewer/rangedStack";
import { concatFailureMessage, resolveConcatStack } from "../viewer/concatVolume";
import { buildConcatResampledVolume, ConcatResampleError, concatResampleErrorMessage, confirmConcatResampleMemory } from "../viewer/concatResample";
import { concatTileId, type ConcatOpened, type ZRange } from "../viewer/virtualLayout";
import type { PhaseInfo } from "../viewer/temporalConcat";
import { useLaunchReload, type LaunchCtxLike } from "../viewer/launchReload";
import { useDeviceClass } from "../mobile/useDeviceClass";
import { imageIdForInstance, imageIdsForLayoutStack } from "../viewer/imageId";
import { formatNumber } from "../viewer/roiStatsText";
import { stepViewportSlice } from "../viewer/sliceStep";
import { isTextEntryTarget, matchesShortcut } from "../shortcuts/registry";
import { useRefPoints } from "../viewer3d/useRefPoints";
import type { PointContext } from "../viewer/pointBridge";
import { MprPointBar, MprPointOverlay, type PointViewport } from "./MprPointOverlay";
import {
  buildMprVolume,
  setupMprViewports,
  setMprCrosshairColors,
  teardownMpr,
  applyMprWl,
  mprDefaultTone,
  resetMprWl,
  applyMprSlab,
  swapMprVolume,
  readMprVrShade,
  setMprWlEnabled,
  mprVrAllowed,
  MPR_VR_DEFAULT_PRESET,
  type MprProjection,
  readMprOverlay,
  probeMpr,
  setMprTouchTool,
  mprPlaneColors,
  setMprCrosshairLinesHidden,
  setMprRoiTool,
  mprVolumeBounds,
  type MprViewportIds,
  type MprOverlay,
  type MprProbe,
  type MprTouchTool,
} from "../viewer/mpr";
import { SliceDuplicatesError, volumeDepthNote, type VolumeDepthNote } from "../viewer/depthVolume";
import { VolumeDepthChip } from "../viewer/VolumeDepthChip";
import { Roi3dOverlay } from "./Roi3dOverlay";
import { MprRoiDialog } from "./MprRoiDialog";
import type { PlaneId, Roi3dShape } from "../viewer/roi3dBox";
import {
  addRoi3d,
  clearRoi3d,
  listRoi3d,
  removeRoi3d,
  selectRoi3d,
  selectedRoi3dId,
  setRoi3dContext,
  subscribeRoi3d,
  updateRoi3d,
} from "../viewer/roiLedger";
import { derivePatientKey } from "../viewer/patientKey";
import { forgetSolidSync, hydrateSolidsForSeries, startSolidAutosave } from "../viewer/roiSolidSync";
import { dimMatches } from "../viewer/maskBridgeCore";
import { startUnloadFlush } from "../viewer/unloadFlush";
import { isSetPreset, presetLabel, presetWindow, wlPresetsForModality } from "../viewer2d/wlPresets";
import { suvForImageId } from "../viewer/suvStore";
import { useWlPresets } from "../viewer2d/wlPresetStore";
import { useI18n } from "../i18n/i18n";
import { desktop } from "../desktopBridge";
import { fetchSettings } from "../settings/settingsApi";
import { relabel, type OrientationScheme } from "../viewer/orientationScheme";
import { resolveSchemeFor } from "../viewer/orientationSchemeIo";
import { hexToRgb255 } from "../viewer/hexColor";
import {
  SLAB_PROJECTIONS,
  SLAB_THICKNESS_PRESETS_MM,
  clampSlabThickness,
  defaultSlabThickness,
} from "../viewer/slabPresets";
import { presetsForModality } from "../viewer/transferFunction";
import { Mpr3dPanel } from "./Mpr3dPanel";
import { useMprAiSeg } from "./useMprAiSeg";
import { useMprMasks } from "./useMprMasks";
import { MaskBar } from "./MaskBar";
import { useMprFusion } from "./useMprFusion";
import { FusionBar } from "./FusionBar";
import { attachMprFusionOverlay, type SectionFusion } from "../viewer/mprFusionLayer";
import { attachMprLabelOverlay, focalSection, type LabelPane } from "../viewer/mprMaskOverlay";
import type { MaskStack } from "../viewer/mprMaskGeometry";
import { AiSegPanel } from "../inference/AiSegPanel";
import { MprPhaseBar } from "./MprPhaseBar";
import { createMprPhaseDirector } from "./mprPhases";
import type { PhaseDirector } from "../viewer/phaseDirector";
import { phaseList, type PhaseSource } from "../viewer/phaseVolumes";
import { intersectThreePlanes, shiftToPoint, type Vec3 } from "../viewer/mprCrossPoint";
import { ManualSpacingBanner } from "../viewer/ManualSpacingBanner";
import { refuseVideoSeries, VolumeRefusedError } from "../viewer/volumeSpacingGate";

const ENGINE_ID = "graphy-mpr-engine";
const TOOL_GROUP_ID = "graphy-mpr-tg";
const VIEWPORT_IDS: MprViewportIds = {
  axial: "mpr-axial",
  sagittal: "mpr-sagittal",
  coronal: "mpr-coronal",
};

interface MprContext {
  study: Study;
  series?: Series;
  /** 範囲つきで開いたタイルから起動したとき、ボリュームをこの範囲だけで組む。 */
  range?: ZRange;
  /** 連結して開いたタイルから起動したとき。選んだシリーズから連結を作り直してボリュームにする。 */
  concat?: { parts: ConcatOpened["parts"]; labels: string[] };
  /** 2D で表示中のチャンネル・時相（メイン画面からの起動には無い＝0）。 */
  c?: number;
  t?: number;
  /** 時間連結タイルの時相の元シリーズとして起動したとき。 */
  phase?: PhaseInfo;
  /** 時間連結の全時相の元（時相の帯で切り替える）。 */
  phaseParts?: { study: Study; series: Series; label: string }[];
  ts: number;
}

type Phase = "idle" | "loading" | "ready" | "error" | "unsupported";

/** 1 面表示のときに切り替える面（`fw/mobile-ui-design.md` §4.2）。 */
type PaneId = "axial" | "sagittal" | "coronal";
const PANES: { id: PaneId; labelKey: string }[] = [
  { id: "axial", labelKey: "mpr.axial" },
  { id: "sagittal", labelKey: "mpr.sagittal" },
  { id: "coronal", labelKey: "mpr.coronal" },
];

export function MprScreen({ status }: { status: AppStatus | null }) {
  const { t } = useI18n();
  const presets = useWlPresets();
  const firstImageIdRef = useRef<string | null>(null);
  const phaseDirRef = useRef<PhaseDirector | null>(null);
  // 時相の切替（時相が 2 つ以上のときだけ）。
  const [phases, setPhases] = useState<{ director: PhaseDirector; sources: PhaseSource[]; fps: number } | null>(null);
  // 狭幅・タッチ端末では 3 面横並びが成立しないので 1 面＋面切替タブにする。
  // 判定は端末クラス（`mobile/useDeviceClass`）。手動でデスクトップ UI を選んでいれば 3 面のまま。
  const { uiMode } = useDeviceClass();
  const singlePane = uiMode === "mobile";
  const [activePane, setActivePane] = useState<PaneId>("axial");
  // モバイルの 1 本指タッチに割り当てるツール（ピンチ Zoom は常時有効・切替対象外）。
  const [touchTool, setTouchTool] = useState<MprTouchTool>("scroll");
  const axialRef = useRef<HTMLDivElement>(null);
  const sagittalRef = useRef<HTMLDivElement>(null);
  const coronalRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<RenderingEngine | null>(null);
  const startedRef = useRef(false);
  // 3D パネルが使うボリュームと、開くときのメモリ予測の材料。
  const volume3dRef = useRef<{ volumeId: string; guard: Parameters<typeof confirmVolumeMemory>[0] } | null>(null);
  const [show3d, setShow3d] = useState(false);
  // 塗りを引くボリューム（時相を切り替えると変わる）。
  const [maskVolumeId, setMaskVolumeId] = useState<string | null>(null);
  const [cross3d, setCross3d] = useState<Vec3 | null>(null);
  const [voi3d, setVoi3d] = useState<{ lower: number; upper: number } | null>(null);
  // 画像が指定する階調（SIGMOID・VOI LUT）。札と 3D パネルに使う。
  const [voiTone, setVoiTone] = useState<ToneRender | null>(null);
  // 3D ROI の保存先（患者・シリーズ）。ボリュームが出来てから確定する。
  const roiSaveRef = useRef<{ patientKey: string; seriesUids: string[] } | null>(null);
  /** この MPR の体積の c/t。別の時相・チャンネルの 3D ROI は出さない。 */
  const [roiDim, setRoiDim] = useState({ c: 0, t: 0 });

  const [phase, setPhase] = useState<Phase>("idle");
  const [message, setMessage] = useState<string>("");
  const [title, setTitle] = useState<string>("");
  const [tilt, setTilt] = useState<number | null>(null);
  const [depthNote, setDepthNote] = useState<VolumeDepthNote | null>(null);
  const [overlays, setOverlays] = useState<Record<string, MprOverlay>>({});
  const [scheme, setScheme] = useState<OrientationScheme>("biped");
  const [probe, setProbe] = useState<MprProbe | null>(null);
  // Slab MIP（fw/slab-mip-design.md §B）。null=通常 MPR。厚みは全幅 mm。
  const [slabProj, setSlabProj] = useState<MprProjection | null>(null);
  const [slabMm, setSlabMm] = useState<number>(5);
  // VR（厚板のボリュームレンダリング）: CT だけ。プリセットと陰影。shade=null はプリセットの既定のまま。
  const [modality, setModality] = useState<string>("");
  const [vrPreset, setVrPreset] = useState<string>(MPR_VR_DEFAULT_PRESET);
  const [vrShade, setVrShade] = useState<boolean | null>(null);
  const [vrShadeDefault, setVrShadeDefault] = useState<boolean | null>(null);
  const prevVrRef = useRef(false);
  const vrAllowed = mprVrAllowed(modality);
  // 表示中のモダリティと「すべて」のうち、値があるもの。
  const shownPresets = wlPresetsForModality(presets, modality || undefined).filter(isSetPreset);
  const vrOn = slabProj === "VR";
  const aiSeg = useMprAiSeg(engineRef, [
    { id: VIEWPORT_IDS.axial, ref: axialRef },
    { id: VIEWPORT_IDS.sagittal, ref: sagittalRef },
    { id: VIEWPORT_IDS.coronal, ref: coronalRef },
  ], slabProj === "VR");

  const mode = status?.mode === "standalone" ? "standalone" : "web";

  // 2D で表示中の塗り。ボリュームレンダリングは断面ではないので出さない。
  const masks = useMprMasks(maskVolumeId);
  const maskStacks = useRef<readonly MaskStack[]>([]);
  maskStacks.current = vrOn ? [] : masks.stacks;
  const maskLayer = useRef<ReturnType<typeof attachMprLabelOverlay> | null>(null);
  // 2D で重ねているシリーズ。塗りと同じく、断面ではない表示には出さない。
  const fusion = useMprFusion(maskVolumeId, mode);
  const fusionContent = useRef<SectionFusion | null>(null);
  fusionContent.current = vrOn ? null : fusion.content;
  const fusionLayer = useRef<ReturnType<typeof attachMprFusionOverlay> | null>(null);
  // カーソルの位置（表示中の面の上の患者座標）
  const [hover, setHover] = useState<Vec3 | null>(null);
  useEffect(() => {
    if (phase !== "ready") return;
    const panes = [
      { id: VIEWPORT_IDS.axial, ref: axialRef },
      { id: VIEWPORT_IDS.sagittal, ref: sagittalRef },
      { id: VIEWPORT_IDS.coronal, ref: coronalRef },
    ].flatMap(({ id, ref }): LabelPane[] => (ref.current ? [{
      element: ref.current,
      viewport: () => (engineRef.current?.getViewport(id) as ReturnType<LabelPane["viewport"]>) ?? null,
    }] : []));
    fusionLayer.current = attachMprFusionOverlay(panes, () => fusionContent.current);
    maskLayer.current = attachMprLabelOverlay(panes, () => maskStacks.current);
    return () => {
      fusionLayer.current?.dispose();
      maskLayer.current?.dispose();
    };
  }, [phase]);
  useEffect(() => maskLayer.current?.redraw(), [masks.stacks, vrOn]);
  useEffect(() => fusionLayer.current?.redraw(), [fusion.content, vrOn]);

  // 3D ROI（メモリのみ）。ツール ON の間は主ボタンのドラッグを作図が受ける（十字線は止める）。
  const [roiTool, setRoiTool] = useState<Roi3dShape | null>(null);
  const [roiDialog, setRoiDialog] = useState(false);
  const allRoiBoxes = useSyncExternalStore(subscribeRoi3d, listRoi3d);
  const roiBoxes = useMemo(
    () => allRoiBoxes.filter((b) => dimMatches(b.c, roiDim.c) && dimMatches(b.t, roiDim.t)),
    [allRoiBoxes, roiDim],
  );
  const roiSelected = useSyncExternalStore(subscribeRoi3d, selectedRoi3dId);


  // 目印（2D の点の ROI）。座標系が分からない・連結ボリュームでは文脈を持たない。
  const [pointCtx, setPointCtx] = useState<PointContext | null>(null);
  const [placing, setPlacing] = useState(false);
  const [pointFailure, setPointFailure] = useState<string | null>(null);
  const moveToRef = useRef<(p: Vec3) => void>(() => {});
  const refPoints = useRefPoints(pointCtx, undefined, (p) => moveToRef.current(p));
  // 十字線の線の表示（この窓を開いている間だけ。保存しない）。
  const [linesHidden, setLinesHidden] = useState(false);
  useEffect(() => {
    if (phase === "ready") setMprCrosshairLinesHidden(TOOL_GROUP_ID, Object.values(VIEWPORT_IDS), linesHidden);
  }, [phase, linesHidden]);
  useEffect(() => {
    if (phase !== "ready") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || e.isComposing || isTextEntryTarget(e.target) || !matchesShortcut("tool-crosshairs", e)) return;
      e.preventDefault();
      setLinesHidden((v) => !v);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [phase]);

  const elFor = useCallback(
    (id: string): HTMLDivElement | null => {
      if (id === VIEWPORT_IDS.axial) return axialRef.current;
      if (id === VIEWPORT_IDS.sagittal) return sagittalRef.current;
      return coronalRef.current;
    },
    [],
  );

  // 方位ラベル/スライス番号のオーバーレイを 3 面ぶん再計算する。
  const refreshOverlays = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    const next: Record<string, MprOverlay> = {};
    for (const id of Object.values(VIEWPORT_IDS)) {
      const el = elFor(id);
      if (el) next[id] = readMprOverlay(engine, id, el);
    }
    setOverlays(next);
  }, [elFor]);

  /**
   * キーボードでのスライス送り（1 打鍵 = 1 スライス）。
   *
   * <p>ホイールは `StackScrollTool` が受けるが、こちらはツールを介さず直接送る。
   * ⚠️ Crosshairs で 3 面が連動するので、送ったあとは 3 面ぶんのオーバーレイを更新する。
   */
  const onCellKey = useCallback(
    (viewportId: string, e: React.KeyboardEvent<HTMLDivElement>) => {
      const prev = matchesShortcut("nav-prev-slice", e.nativeEvent);
      const next = matchesShortcut("nav-next-slice", e.nativeEvent);
      if (!prev && !next) return;
      e.preventDefault();
      const engine = engineRef.current;
      if (!engine) return;
      stepViewportSlice(engine.getViewport(viewportId), next ? 1 : -1);
      refreshOverlays();
    },
    [refreshOverlays],
  );

  // 時相を切り替えるときに掛け直すスラブ（切替は起動時に作った関数から呼ぶので ref で渡す）。
  const slabRef = useRef<Parameters<typeof swapMprVolume>[3]>({ projection: null, thicknessMm: 5 });
  slabRef.current = { projection: slabProj, thicknessMm: slabMm, vrPreset, shade: vrShade ?? undefined };
  const loadedCtxRef = useRef<LaunchCtxLike | null>(null);
  useLaunchReload("graphy-mpr-ctx", loadedCtxRef);
  const start = useCallback(async () => {
    // ctx 読み取り。
    let ctx: MprContext | null = null;
    try {
      const raw = localStorage.getItem("graphy-mpr-ctx");
      if (raw) ctx = JSON.parse(raw) as MprContext;
    } catch {
      ctx = null;
    }
    if (!ctx?.study) {
      setPhase("error");
      setMessage(t("mpr.noContext"));
      return;
    }
    // web も対応: imageId は BFF(WADO-RS) 経由の wadouri。ボリューム構築は cornerstone が
    // 各スライスを BFF から読み込む（standalone と同一経路）。

    loadedCtxRef.current = ctx;
    setPhase("loading");
    setMessage(t("mpr.loading"));

    try {
      await ensureCornerstoneInitialized();

      // シリーズ解決: ctx にあればそれ、無ければ最多インスタンスのシリーズ。
      let series = ctx.series;
      if (!series) {
        const list = await fetchSeries(ctx.study.studyInstanceUid);
        series = list.slice().sort((a, b) => b.numberOfInstances - a.numberOfInstances)[0];
      }
      if (!series) {
        setPhase("error");
        setMessage(t("mpr.noSeries"));
        return;
      }
      const cc = ctx.concat ? await resolveConcatStack(ctx.concat.parts, mode) : null;
      if (cc && !cc.ok) {
        setPhase("error");
        setMessage(concatFailureMessage(cc, t));
        return;
      }
      // 面内の格子が違う連結: 元のスライスを並べず、共通の格子へ再サンプルしたメモリ内ボリュームにする。
      const rs = cc?.ok && cc.kind === "resample" ? cc : null;
      for (const p of ctx.concat?.parts ?? [{ study: ctx.study, series }]) await refuseVideoSeries(p.study.studyInstanceUid, p.series.seriesInstanceUid, "volumeSpacing.screen.mpr");
      setModality(series.modality ?? "");
      const baseTitle = ctx.concat ? ctx.concat.labels.join(" + ") : series.seriesDescription || series.seriesInstanceUid;
      setTitle(ctx.phase ? `${baseTitle}${t("series.concat.phaseTitle", { n: ctx.phase.index + 1, total: ctx.phase.total, label: ctx.phase.label })}` : baseTitle);

      // レイアウトのセル（表示中の c・t）から組む。インスタンスから組むと、フレームを持つシリーズ
      // （Parametric Map）や複数時相のシリーズで正しいボリュームにならない。
      // レイアウトは面内サイズと画素形式としてメモリの予測（fw/volume-memory-guard.md V2）にも使う。
      const guardLayout = cc?.ok ? cc.dto : await fetchSeriesLayout(
        ctx.study.studyInstanceUid,
        series.seriesInstanceUid,
      ).catch(() => null);
      if (tooFineForVolumeRendering(guardLayout)) {
        // ボクセルが描画ライブラリの最小のスラブより細かい（顕微鏡など）。組んでも正しく描けないので、理由を出して止める
        setPhase("error");
        setMessage(t("volume.tooFine", { voxel: String(finestVoxelMm(guardLayout)?.toPrecision(3)), min: String(MIN_SLAB_MM) }));
        return;
      }
      const c0 = Math.min(Math.max(0, ctx.c ?? 0), (guardLayout?.nC ?? 1) - 1);
      const t0 = Math.min(Math.max(0, ctx.t ?? 0), (guardLayout?.nT ?? 1) - 1);
      let imageIds: string[];
      if (cc?.ok) {
        imageIds = cc.kind === "stack" ? cc.imageIds : [];
      } else if (ctx.range) {
        // 範囲つき: 全体に黙って戻さない（フォールバックもしない）。
        const ranged = rangedStackIds(guardLayout, mode, ctx.study.studyInstanceUid, series.seriesInstanceUid, c0, t0, ctx.range);
        if (!ranged.ok) {
          setPhase("error");
          setMessage(t(`series.range.fail.${ranged.reason}`));
          return;
        }
        imageIds = ranged.imageIds;
      } else {
        imageIds = guardLayout
          ? imageIdsForLayoutStack(guardLayout.cells, mode, c0, t0, ctx.study.studyInstanceUid, series.seriesInstanceUid)
          : [];
      }
      if (!ctx.range && !cc && imageIds.length < 3 && (!guardLayout || (guardLayout.nC <= 1 && guardLayout.nT <= 1))) {
        const instances = await fetchInstances(ctx.study.studyInstanceUid, series.seriesInstanceUid);
        imageIds = instances.map((i) =>
          imageIdForInstance(mode, i.sopInstanceUid, ctx.study.studyInstanceUid, series.seriesInstanceUid),
        );
      }
      if (!rs && imageIds.length < 3) {
        setPhase("error");
        setMessage(t("mpr.needVolume"));
        return;
      }

      const memDecision = rs ? { proceed: confirmConcatResampleMemory(rs.plan, t), enforceMaxBytes: undefined } : await confirmVolumeMemory({
        layout: guardLayout,
        sliceCount: imageIds.length,
        modality: series.modality,
        target: "mpr",
        t18n: t,
      });
      if (!memDecision.proceed) {
        // キャンセル時は画面が空のままになるので、理由を出しておく。
        setPhase("error");
        setMessage(t("common.volumeMemCanceled"));
        return;
      }

      firstImageIdRef.current = imageIds[0] ?? null;

      // web: 全スライスを 1 リクエストで BFF キャッシュに載せてから volume 構築（個別 WADO-RS 往復を回避）。
      if (mode === "web") {
        for (const p of ctx.concat?.parts ?? [{ study: ctx.study, series }]) {
          try {
            await prefetchSeries(p.study.studyInstanceUid, p.series.seriesInstanceUid);
          } catch {
            /* prefetch は最適化。失敗しても個別取得で続行 */
          }
        }
      }

      const volumeId = `graphy-mpr-vol:${ctx.concat ? concatTileId(ctx.concat.parts.map((p) => ({ study: p.study.studyInstanceUid, series: p.series.seriesInstanceUid }))) : series.seriesInstanceUid}`;
      const built = rs
        ? await buildConcatResampledVolume({
            mode, sources: ctx.concat!.parts, parts: rs.parts, plan: rs.plan, volumeId,
            onProgress: (f) => setMessage(t("concat.resampling", { pct: Math.round(f * 100) })),
          })
        : await buildMprVolume(imageIds, series.modality, volumeId, {
        maxBytes: memDecision.enforceMaxBytes,
      });
      setTilt(built.corrected ? (built.tiltAngleDeg ?? null) : null);
      setDepthNote(volumeDepthNote(built.geometry, built.grid));
      setScheme(await resolveSchemeFor(built.sortedImageIds?.[0] ?? imageIds[0]));

      const els = axialRef.current && sagittalRef.current && coronalRef.current;
      if (!els) {
        setPhase("error");
        setMessage(t("mpr.error"));
        return;
      }

      // 十字線の色（環境設定）。読めなければ既定（面ごとの色）。設定を変えたら開き直すと反映する。
      await fetchSettings()
        .then((m) => setMprCrosshairColors(m["mpr.crosshairColorMode"], hexToRgb255(m["mpr.crosshairColor"])))
        .catch(() => setMprCrosshairColors(undefined, null));
      const engine = new RenderingEngine(ENGINE_ID);
      engineRef.current = engine;
      await setupMprViewports(
        engine,
        ENGINE_ID,
        { axial: axialRef.current!, sagittal: sagittalRef.current!, coronal: coronalRef.current! },
        VIEWPORT_IDS,
        volumeId,
        TOOL_GROUP_ID,
      );
      volume3dRef.current = {
        volumeId,
        guard: { layout: guardLayout, sliceCount: imageIds.length, modality: series.modality, target: "viewer3d", t18n: t },
      };
      // 保存済みの 3D ROI を読み込む（読めなくても空で続行。保存は読めた版を土台にする）。
      const patientKey = derivePatientKey(ctx.study);
      setRoi3dContext({ studyUid: ctx.study.studyInstanceUid, seriesUid: series.seriesInstanceUid, patientKey });
      // 連結は元の全シリーズの ROI を読む。新しく作る ROI は先頭のシリーズに付ける。
      const seriesUids = [...new Set([series.seriesInstanceUid, ...(ctx.concat?.parts.map((p) => p.series.seriesInstanceUid) ?? [])])];
      for (const uid of seriesUids) await hydrateSolidsForSeries(patientKey, uid);
      setRoiDim({ c: ctx.c ?? 0, t: ctx.t ?? 0 });
      roiSaveRef.current = { patientKey, seriesUids };
      setPhase("ready");
      setMaskVolumeId(volumeId);
      // 目印: 1 つのシリーズの体積で、座標系が分かるときだけ
      const forUid = guardLayout?.frameOfReferenceUID;
      if (!ctx.concat && forUid) {
        setPointCtx({ patientKey, forUid, studyUid: ctx.study.studyInstanceUid, seriesUid: series.seriesInstanceUid, c: c0, t: t0 });
      }
      // AI 分割は、1 つのシリーズ全体（時相・チャンネルが 1 つ）を開いたときだけ。送る画像の格子と対応させる
      const whole = !ctx.concat && !ctx.range && !ctx.phase && !!guardLayout && guardLayout.nC <= 1 && guardLayout.nT <= 1;
      aiSeg.setSource(whole ? {
        studyUid: ctx.study.studyInstanceUid, seriesUid: series.seriesInstanceUid, patientKey,
        seriesLabel: series.seriesDescription || series.seriesInstanceUid, c: c0, t: t0, imageIds,
      } : null);
      // 時相の帯。4D の 1 シリーズは T、時間連結は元のシリーズが時相。連結・範囲つきのボリュームには出さない。
      const parts = ctx.phaseParts && ctx.phaseParts.length >= 2 ? ctx.phaseParts : undefined;
      const sources = ctx.concat || ctx.range ? [] : phaseList({
        studyUid: ctx.study.studyInstanceUid, seriesUid: series.seriesInstanceUid, c: c0, nT: guardLayout?.nT ?? 1,
        parts: parts?.map((p) => ({ part: p, label: p.label })),
      });
      if (sources.length >= 2) {
        const startIndex = Math.min(Math.max(0, parts ? ctx.phase?.index ?? 0 : t0), sources.length - 1);
        let shown = volumeId;
        const director = createMprPhaseDirector({
          sources, startIndex, startVolumeId: volumeId, mode, modality: series.modality,
          maxBytes: memDecision.enforceMaxBytes, budgetBytes: getAppliedVolumeMaxMb() * 1024 * 1024,
          currentVolumeId: () => shown,
          show: async (i, vid) => {
            await swapMprVolume(engine, Object.values(VIEWPORT_IDS), vid, slabRef.current);
            shown = vid;
            setMaskVolumeId(vid);
            if (volume3dRef.current) volume3dRef.current = { ...volume3dRef.current, volumeId: vid };
            const src = sources[i];
            setRoiDim({ c: src.c, t: src.t });
            setProbe(null);
            // 時相が別のシリーズなら、その座標系を読み直すまで目印を出さない
            if (parts) {
              setPointCtx(null);
              void fetchSeriesLayout(src.studyUid, src.seriesUid).then((l) => {
                if (l.frameOfReferenceUID && phaseDirRef.current?.getState().index === i) {
                  setPointCtx({ patientKey, forUid: l.frameOfReferenceUID, studyUid: src.studyUid, seriesUid: src.seriesUid, c: src.c, t: src.t });
                }
              }).catch(() => {});
            } else {
              setPointCtx((prev) => (prev ? { ...prev, t: src.t } : prev));
            }
            if (parts) setTitle(`${src.label}${t("series.concat.phaseTitle", { n: i + 1, total: sources.length, label: src.label })}`);
            refreshOverlays();
          },
        });
        const fps = await fetchSettings().then((m) => Number(m["viewer.cineFps"])).catch(() => NaN);
        phaseDirRef.current = director;
        setPhases({ director, sources, fps: Math.max(1, Math.min(30, fps || 10)) });
      }
      // 初回オーバーレイ計算（レイアウト確定後に読む）。
      requestAnimationFrame(() => refreshOverlays());
    } catch (e) {
      setPhase("error");
      // キャッシュ上限超過は cornerstone の生メッセージ（CACHE_SIZE_EXCEEDED / is not cacheable）では
      // 利用者が対処できないため、対処を書いた案内に差し替える（fw/volume-memory-guard.md V1）。
      setMessage(
        e instanceof VolumeRefusedError ? e.message :
        isCacheSizeExceeded(e)
          ? t("common.volumeMemExceeded", { budgetMb: String(getAppliedVolumeMaxMb()) })
          : e instanceof ConcatResampleError
            ? concatResampleErrorMessage(e, t)
            : e instanceof SliceDuplicatesError
              ? t("volumeDepth.duplicates")
              : `${t("mpr.error")}: ${String(e)}`,
      );
    }
  }, [mode, t]);

  // status(=mode) が確定してから 1 度だけ起動する。マウント時は status=null のことが多く、
  // 早期に走らせると mode が "web" と誤判定されるため待つ。
  useEffect(() => {
    if (startedRef.current || !status) return;
    startedRef.current = true;
    void start();
  }, [status, start]);

  useEffect(() => {
    if (phase !== "ready" || singlePane) return;
    setMprRoiTool(TOOL_GROUP_ID, roiTool !== null);
  }, [phase, singlePane, roiTool]);

  // 3D ROI の編集を、落ち着いてから患者単位ドキュメントへ保存し、他の窓の保存も取り込む
  // （2D 窓と同じ経路 `roiSolidSync`）。解除時は保留中の保存を流し切る（窓を閉じて消えない）。
  useEffect(() => {
    if (phase !== "ready") return;
    const target = roiSaveRef.current;
    if (!target) return;
    const stop = startSolidAutosave(target.patientKey);
    return () => {
      stop();
      for (const uid of target.seriesUids) forgetSolidSync(target.patientKey, uid);
    };
  }, [phase]);

  // 閉じる・再読み込みの直前に、保存待ちの 3D ROI を送る。
  useEffect(() => startUnloadFlush(), []);

  // アンマウント時のみ後片付け（status 変化で破棄しないよう分離）。
  useEffect(() => {
    return () => {
      clearRoi3d();
      phaseDirRef.current?.dispose();
      teardownMpr(engineRef.current, TOOL_GROUP_ID);
      engineRef.current = null;
    };
  }, []);

  // セルのサイズが変わったら（ready で読み出し行・操作部が現れて縮む、ウィンドウのサイズ変更）、canvas を表示寸法へ合わせる。
  // これが無いと canvas の内部サイズが作った時のまま残り、画像が縦に潰れて表示され、ホバー・十字線の座標とずれる。
  useEffect(() => {
    if (phase !== "ready") return;
    // 最初の 1 回（ready で読み出し行などが現れて縮んだ直後。まだ利用者が何も操作していない）は、新しいセルの大きさへ
    // 再フィットする。以後（ウィンドウのサイズ変更）はカメラ（スライス位置・十字線・ズーム・パン）を保つ。
    let first = true;
    return observeResize([axialRef.current, sagittalRef.current, coronalRef.current], () => {
      const engine = engineRef.current;
      if (!engine) return;
      try {
        engine.resize(true, !first);
        first = false;
      } catch {
        /* エンジン破棄済み等は無視 */
      }
      refreshOverlays();
    });
  }, [phase, refreshOverlays]);

  // 窓の出自（3 面は同じ窓なので、最後に変わったものを出す）。
  const [wlSource, setWlSource] = useState<WindowSourceState | null>(null);
  useEffect(() => {
    if (phase !== "ready") return;
    const elements = Object.values(VIEWPORT_IDS).map(elFor).filter((el): el is HTMLDivElement => !!el);
    const onSource = (e: Event) => setWlSource((e as CustomEvent<WindowSourceState>).detail);
    for (const el of elements) el.addEventListener(WINDOW_SOURCE_EVENT, onSource);
    setWlSource(getWindowSource(elements[0]));
    return () => {
      for (const el of elements) el.removeEventListener(WINDOW_SOURCE_EVENT, onSource);
    };
  }, [phase, elFor]);

  // カメラ変更（Crosshairs ジャンプ・スライス送り・pan/zoom）でオーバーレイを追従。
  useEffect(() => {
    if (phase !== "ready") return;
    // cornerstone はカメラの変化を各ビューポートの要素へ出す（eventTarget には来ない）。
    const onCam = () => refreshOverlays();
    const elements = Object.values(VIEWPORT_IDS).map(elFor).filter((el): el is HTMLDivElement => !!el);
    for (const el of elements) el.addEventListener(Enums.Events.CAMERA_MODIFIED, onCam);
    return () => {
      for (const el of elements) el.removeEventListener(Enums.Events.CAMERA_MODIFIED, onCam);
    };
  }, [phase, elFor, refreshOverlays]);

  // 3 面に当たっている階調。窓を変えると VOI LUT は線形になる。
  useEffect(() => {
    if (phase !== "ready") return;
    const read = () => {
      const vp = engineRef.current?.getViewport(VIEWPORT_IDS.axial);
      const kind = vp ? volumeToneOf(vp) : null;
      const series = kind ? mprDefaultTone(vp as Parameters<typeof mprDefaultTone>[0]) : null;
      setVoiTone((prev) => (prev?.kind === series?.kind ? prev : series));
    };
    read();
    const elements = Object.values(VIEWPORT_IDS).map((id) => engineRef.current?.getViewport(id)?.element).filter((el): el is HTMLDivElement => !!el);
    for (const el of elements) el.addEventListener(Enums.Events.VOI_MODIFIED, read);
    return () => {
      for (const el of elements) el.removeEventListener(Enums.Events.VOI_MODIFIED, read);
    };
  }, [phase]);

  // 3D パネル: 3 面の交点と窓を追う。cornerstone はカメラと窓の変化を各ビューポートの要素へ出す。
  useEffect(() => {
    if (phase !== "ready" || !show3d) return;
    const ids = [VIEWPORT_IDS.axial, VIEWPORT_IDS.sagittal, VIEWPORT_IDS.coronal];
    const readPoint = () => {
      const engine = engineRef.current;
      if (!engine) return;
      const planes = ids.flatMap((id) => {
        const camera = engine.getViewport(id)?.getCamera();
        return camera?.focalPoint && camera.viewPlaneNormal
          ? [{ point: camera.focalPoint, normal: camera.viewPlaneNormal }]
          : [];
      });
      setCross3d(intersectThreePlanes(planes));
    };
    const readVoi = (e?: Event) => {
      const fromEvent = (e as CustomEvent | undefined)?.detail?.range;
      const vp = engineRef.current?.getViewport(VIEWPORT_IDS.axial) as
        | { getProperties?: () => { voiRange?: { lower: number; upper: number } } }
        | undefined;
      const range = fromEvent ?? vp?.getProperties?.().voiRange;
      if (range) setVoi3d({ lower: range.lower, upper: range.upper });
    };
    readPoint();
    readVoi();
    const elements = ids.map(elFor).filter((el): el is HTMLDivElement => !!el);
    for (const el of elements) {
      el.addEventListener(Enums.Events.CAMERA_MODIFIED, readPoint);
      el.addEventListener(Enums.Events.VOI_MODIFIED, readVoi);
    }
    return () => {
      for (const el of elements) {
        el.removeEventListener(Enums.Events.CAMERA_MODIFIED, readPoint);
        el.removeEventListener(Enums.Events.VOI_MODIFIED, readVoi);
      }
    };
  }, [phase, show3d, elFor]);

  // 3D で指した位置へ 3 面を移す。各面は法線方向にだけ動くので、ズームとパンは変わらない。
  const moveTo = useCallback((point: Vec3) => {
    const engine = engineRef.current;
    if (!engine) return;
    for (const id of Object.values(VIEWPORT_IDS)) {
      const viewport = engine.getViewport(id);
      const camera = viewport?.getCamera();
      if (!camera?.focalPoint || !camera.position || !camera.viewPlaneNormal) continue;
      const next = shiftToPoint(
        { focalPoint: camera.focalPoint, position: camera.position, viewPlaneNormal: camera.viewPlaneNormal },
        point,
      );
      if (!next) continue;
      viewport.setCamera(next);
      viewport.render();
    }
  }, []);

  moveToRef.current = moveTo;

  const goToPoint = (uid: string) => {
    const p = refPoints.points.find((x) => x.uid === uid);
    if (!p) return;
    moveTo(p.lps);
    refPoints.select(uid); // 2D・3D も同じ点へ
  };
  const placeBlocked = vrOn ? "mpr.points.vrNote" : slabProj ? "mpr.points.slabNote" : aiSeg.open ? "mpr.points.aiNote" : null;
  const placeOn = placing && !placeBlocked && !roiTool && refPoints.connected === true;
  const placePoint = (lps: Vec3) => {
    setPointFailure(null);
    void refPoints.add(lps).then((r) => {
      if (!r.ok) setPointFailure(`refPoint.fail.${r.reason}`);
    });
  };
  const pointOverlay = (viewportId: string, hostRef: React.RefObject<HTMLDivElement>) =>
    phase === "ready" ? (
      <MprPointOverlay
        hostRef={hostRef}
        viewport={() => (engineRef.current?.getViewport(viewportId) as unknown as PointViewport) ?? null}
        refPoints={refPoints}
        placing={placeOn}
        hidden={vrOn}
        onPlace={placePoint}
        onOutside={() => setPointFailure("refPoint.fail.outOfRange")}
      />
    ) : null;

  /** 3 面の交点を中心にして Slicer を開く（斜めの断面の上で測る）。 */
  const openSlicerHere = () => {
    const engine = engineRef.current;
    const loaded = loadedCtxRef.current;
    if (!engine || !loaded) return;
    const planes = Object.values(VIEWPORT_IDS).flatMap((id) => {
      const camera = engine.getViewport(id)?.getCamera();
      return camera?.focalPoint && camera.viewPlaneNormal ? [{ point: camera.focalPoint, normal: camera.viewPlaneNormal }] : [];
    });
    const center = intersectThreePlanes(planes);
    if (!center) return;
    localStorage.setItem("graphy-slicer-ctx", JSON.stringify({ ...loaded, center, ts: Date.now() }));
    const d = desktop();
    if (d?.openViewer) void d.openViewer("slicer");
    else window.open(`${window.location.pathname}#slicer`, "graphy-slicer");
  };

  const toggle3d = async () => {
    if (show3d) {
      setShow3d(false);
      return;
    }
    const source = volume3dRef.current;
    if (!source) return;
    // 3D はボリュームをもう 1 本持つので、開く前に予測して確認する。
    if ((await confirmVolumeMemory(source.guard)).proceed) setShow3d(true);
  };

  // モバイル(singlePane)のみ: 1 本指タッチのツールをトグルに追従（ピンチ Zoom は常時）。
  // desktop では呼ばない（Crosshairs を Active Primary のまま保つ）。ツールグループ生成後にのみ効く。
  useEffect(() => {
    if (!singlePane || phase !== "ready") return;
    setMprTouchTool(TOOL_GROUP_ID, touchTool);
  }, [singlePane, phase, touchTool]);

  // マウス直下の実空間座標＋輝度値を上段に出す。
  const onCellMove = useCallback((viewportId: string, e: React.MouseEvent<HTMLDivElement>) => {
    const engine = engineRef.current;
    if (!engine) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const r = probeMpr(engine, viewportId, e.clientX - rect.left, e.clientY - rect.top);
    if (r) setProbe(r);
    const vp = engine.getViewport(viewportId) as ReturnType<LabelPane["viewport"]>;
    if (vp) {
      const s = focalSection(vp);
      const x = e.clientX - rect.left, y = e.clientY - rect.top;
      setHover([0, 1, 2].map((q) => s.origin[q] + x * s.du[q] + y * s.dv[q]) as Vec3);
    }
  }, []);

  const viewportIds = [VIEWPORT_IDS.axial, VIEWPORT_IDS.sagittal, VIEWPORT_IDS.coronal];
  const onPreset = (value: string) => {
    const engine = engineRef.current;
    if (!engine) return;
    if (value === "default") {
      resetMprWl(engine, viewportIds);
      // resetProperties はスラブ厚も既定へ戻すので、選択中のスラブを掛け直す。
      applyMprSlab(engine, viewportIds, { projection: slabProj, thicknessMm: slabMm, vrPreset, shade: vrShade ?? undefined });
    } else {
      const p = shownPresets.find((x) => x.key === value);
      if (p) {
        const w = presetWindow(p, firstImageIdRef.current ? suvForImageId(firstImageIdRef.current)?.scale : undefined);
        applyMprWl(engine, viewportIds, w.center, w.width);
      }
    }
  };

  // automator 用（dev ビルドのみ）: 3 面の描画の実測と、VR スラブの可否の測定口。
  useEffect(() => {
    installDebugApi();
    publishMprControl(ENGINE_ID);
    return () => publishMprControl(null);
  }, []);

  // スラブ設定の変更を 3 面へ反映（ready 後のみ）。
  useEffect(() => {
    const engine = engineRef.current;
    if (phase !== "ready" || !engine) return;
    const ids = [VIEWPORT_IDS.axial, VIEWPORT_IDS.sagittal, VIEWPORT_IDS.coronal];
    const wasVr = prevVrRef.current;
    applyMprSlab(engine, ids, {
      projection: slabProj,
      thicknessMm: slabMm,
      vrPreset,
      shade: vrShade ?? undefined,
    });
    if (wasVr && !vrOn) {
      // VR を抜けたら、W/L ツールを戻し、既定の W/L（グレースケール）へ戻す。
      setMprWlEnabled(TOOL_GROUP_ID, true, touchTool);
      resetMprWl(engine, ids);
      applyMprSlab(engine, ids, { projection: slabProj, thicknessMm: slabMm });
    }
    if (!wasVr && vrOn) {
      setMprWlEnabled(TOOL_GROUP_ID, false, touchTool);
      // 陰影の初期表示はプリセットの値
      if (vrShade === null) setVrShadeDefault(readMprVrShade(engine, ids));
    }
    prevVrRef.current = vrOn;
  }, [phase, slabProj, slabMm, vrPreset, vrShade, vrOn, touchTool]);

  const onSlabProj = (value: string) => {
    const next = value === "OFF" ? null : (value as MprProjection);
    if (next === "VR" && !vrAllowed) return;
    // OFF から入るときだけ投影方式の既定厚にする（利用者が選んだ厚みは保つ）。
    if (next && !slabProj) setSlabMm(next === "VR" ? 5 : defaultSlabThickness(next));
    setSlabProj(next);
  };

  const busy = phase === "loading" || phase === "idle";

  const roiOverlay = (viewportId: string, plane: PlaneId, hostRef: React.RefObject<HTMLDivElement>) =>
    phase === "ready" ? (
      <Roi3dOverlay
        engine={engineRef.current}
        viewportId={viewportId}
        plane={plane}
        hostRef={hostRef}
        boxes={roiBoxes}
        selectedId={roiSelected}
        drawShape={singlePane ? null : roiTool}
        onCreate={addRoi3d}
        onChange={updateRoi3d}
        onSelect={selectRoi3d}
      />
    ) : null;

  return (
    <div style={root}>
      <div style={header}>
        {/* 狭幅では別ウィンドウではなく同一タブの hash 遷移で来るので、戻る導線を出す。 */}
        {singlePane && (
          <button
            style={backBtn}
            onClick={() => window.history.back()}
            aria-label={t("mobile.back")}
            data-testid="mpr-back"
          >
            ‹
          </button>
        )}
        <span style={hTitle}>{t("main.toolbar.mpr")}</span>
        {title && <span style={hSeries}>{title}</span>}
        {phase === "ready" && !singlePane && (
          <button type="button" style={wlSelect} data-testid="mpr-open-slicer" onClick={openSlicerHere}>
            {t("mpr.openSlicer")}
          </button>
        )}
        {phase === "ready" && (
          <label style={wlWrap}>
            <span style={wlLabel}>{t("viewer2d.wl.preset")}</span>
            <select style={wlSelect} data-testid="mpr-wl-preset" defaultValue="default" disabled={vrOn} onChange={(e) => onPreset(e.target.value)}>
              <option value="default">{t("viewer2d.wl.default")}</option>
              {shownPresets.map((p) => (
                <option key={p.key} value={p.key}>
                  {presetLabel(p, t)}
                </option>
              ))}
            </select>
          </label>
        )}
        {phase === "ready" && !vrOn && wlSource && (
          <span
            data-testid="mpr-wl-origin"
            data-origin={wlSource.origin}
            data-reason={wlSource.reason ?? ""}
            style={wlLabel}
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
        {phase === "ready" && !vrOn && voiTone && (
          <span data-testid="mpr-voi-tone" data-tone={voiTone.kind} style={wlLabel}>
            {voiTone.kind === "sigmoid" ? "SIGMOID" : "VOI LUT"}
          </span>
        )}
        {phase === "ready" && (
          <label style={wlWrap} title={t("mpr.slab.title")}>
            <span style={wlLabel}>{t("mpr.slab")}</span>
            <select
              style={wlSelect}
              value={slabProj ?? "OFF"}
              onChange={(e) => onSlabProj(e.target.value)}
              data-testid="mpr-slab-projection"
            >
              <option value="OFF">{t("mpr.slab.off")}</option>
              {SLAB_PROJECTIONS.map((p) => (
                <option key={p} value={p}>
                  {t(`series.thickSlab.proj.${p.toLowerCase()}`)}
                </option>
              ))}
              <option value="VR" disabled={!vrAllowed} title={vrAllowed ? undefined : t("mpr.slab.vr.ctOnly")} data-testid="mpr-slab-vr-option">
                {t("mpr.slab.vr")}
              </option>
            </select>
            <select
              style={wlSelect}
              value={(SLAB_THICKNESS_PRESETS_MM as readonly number[]).includes(slabMm) ? String(slabMm) : "custom"}
              disabled={!slabProj}
              onChange={(e) => {
                if (e.target.value !== "custom") setSlabMm(Number(e.target.value));
              }}
              data-testid="mpr-slab-thickness"
            >
              {SLAB_THICKNESS_PRESETS_MM.map((mm) => (
                <option key={mm} value={mm}>
                  {mm} mm
                </option>
              ))}
              {!(SLAB_THICKNESS_PRESETS_MM as readonly number[]).includes(slabMm) && (
                <option value="custom">{t("viewer3d.slab.custom")}</option>
              )}
            </select>
            {/* 任意の厚み（全幅 mm、0.5〜200 に丸め）。確定（Enter/フォーカス移動）で反映。 */}
            <input
              key={slabMm}
              type="number"
              min={0.5}
              max={200}
              step={0.5}
              defaultValue={slabMm}
              disabled={!slabProj}
              onBlur={(e) => {
                const v = Number(e.target.value);
                if (e.target.value !== "" && Number.isFinite(v)) setSlabMm(clampSlabThickness(v));
                else e.target.value = String(slabMm);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              }}
              style={{ ...wlSelect, width: 60 }}
              aria-label={t("viewer3d.slab.thickness")}
              data-testid="mpr-slab-thickness-input"
            />
            <span style={wlLabel}>mm</span>
          </label>
        )}
        {phase === "ready" && !singlePane && (
          <label style={wlWrap} title={t("mpr.roi3d.toolHint")}>
            <span style={wlLabel}>{t("mpr.roi3d.tool")}</span>
            <select
              style={wlSelect}
              value={roiTool ?? "OFF"}
              onChange={(e) => {
                setRoiTool(e.target.value === "OFF" ? null : (e.target.value as Roi3dShape));
                setPlacing(false);
              }}
              data-testid="mpr-roi3d-tool"
            >
              <option value="OFF">{t("mpr.roi3d.off")}</option>
              <option value="box">{t("mpr.roi3d.box")}</option>
              <option value="ellipsoid">{t("mpr.roi3d.ellipsoid")}</option>
            </select>
            <button style={wlSelect} onClick={() => setRoiDialog(true)} data-testid="mpr-roi3d-measure">
              {t("mpr.roi3d.measure")}
            </button>
          </label>
        )}
        {phase === "ready" && vrOn && (
          <label style={wlWrap}>
            <span style={wlLabel}>{t("mpr.slab.vr.preset")}</span>
            <select
              style={wlSelect}
              value={vrPreset}
              onChange={(e) => {
                setVrPreset(e.target.value);
                setVrShade(null);
              }}
              data-testid="mpr-slab-vr-preset"
            >
              {presetsForModality("CT").map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
            <label style={wlLabel}>
              <input
                type="checkbox"
                checked={vrShade ?? vrShadeDefault ?? true}
                onChange={(e) => setVrShade(e.target.checked)}
                data-testid="mpr-slab-vr-shade"
              />{" "}
              {t("mpr.slab.vr.shade")}
            </label>
            <span style={wlLabel} data-testid="mpr-slab-vr-wl-locked">
              {t("mpr.slab.vr.wlLocked")}
            </span>
          </label>
        )}
        {phase === "ready" && !singlePane && (
          <button
            type="button"
            style={show3d ? toggleOn : toggleOff}
            aria-pressed={show3d}
            title={t("mpr.view3d.toggleHint")}
            onClick={() => void toggle3d()}
            data-testid="mpr-3d-toggle"
          >
            {t("mpr.view3d.toggle")}
          </button>
        )}
        {phase === "ready" && !singlePane && desktop()?.computeConfirm && (
          <button
            type="button"
            style={aiSeg.open ? toggleOn : toggleOff}
            aria-pressed={aiSeg.open}
            disabled={!aiSeg.available || vrOn}
            title={t(aiSeg.available ? "mpr.aiSeg.hint" : "mpr.aiSeg.unavailable")}
            onClick={aiSeg.toggle}
            data-testid="mpr-ai-seg"
          >
            {t("mpr.aiSeg")}
          </button>
        )}
        {phase === "ready" && (
          <button
            type="button"
            style={{ ...(linesHidden ? toggleOff : toggleOn), whiteSpace: "nowrap" }}
            aria-pressed={!linesHidden}
            title={t("mpr.crosshair.hint")}
            onClick={() => setLinesHidden((v) => !v)}
            data-testid="mpr-crosshair-toggle"
          >
            {t(linesHidden ? "mpr.crosshair.hidden" : "mpr.crosshair.shown")}
          </button>
        )}
        <VolumeDepthChip note={depthNote} style={tiltChip} />
        {tilt !== null && (
          <span style={tiltChip} title={t("mpr.tiltCorrectedHint")}>
            {t("mpr.tiltCorrected", { deg: tilt.toFixed(1) })}
          </span>
        )}
      </div>
      <ManualSpacingBanner />
      {phase === "ready" && (
        <div style={readout} data-testid="mpr-readout">
          {probe ? (
            <>
              <span style={roItem}>
                <b style={roKey}>X</b> {probe.world[0].toFixed(1)}
                <b style={roKey}>Y</b> {probe.world[1].toFixed(1)}
                <b style={roKey}>Z</b> {probe.world[2].toFixed(1)}
                <span style={roUnit}>mm</span>
              </span>
              {probe.ijk && (
                <span style={roItem}>
                  <b style={roKey}>{t("mpr.voxel")}</b> {probe.ijk[0]},{probe.ijk[1]},{probe.ijk[2]}
                </span>
              )}
              <span style={roItem}>
                <b style={roKey}>{t("mpr.value")}</b>{" "}
                {probe.value === null ? "—" : formatNumber(probe.value, 0) /* 1 未満は有効数字 3 桁（ADC を 0 に潰さない） */}
                {slabProj && <span style={roUnit}> {t("mpr.slab.probeNote")}</span>}
              </span>
            </>
          ) : (
            <span style={roHint}>{t("mpr.probeHint")}</span>
          )}
          {!singlePane && (
            <MprPointBar
              refPoints={refPoints}
              placing={placeOn}
              onTogglePlace={() => {
                setPointFailure(null);
                setRoiTool(null);
                setPlacing(!placeOn);
              }}
              onGo={goToPoint}
              placeBlocked={placeBlocked}
              failure={pointFailure}
            />
          )}
          <span style={{ marginLeft: "auto" }}>
            <FusionBar
              fusion={fusion}
              prefix="mpr"
              value={hover && !vrOn ? fusion.valueAt(hover) : null}
              note={vrOn ? t("mpr.fusion.vrNote") : slabProj ? t("mpr.fusion.slabNote") : null}
            />
          </span>
          <span>
            <MaskBar
              masks={masks}
              prefix="mpr"
              note={vrOn ? t("mpr.mask.vrNote") : slabProj ? t("mpr.mask.slabNote") : null}
            />
          </span>
        </div>
      )}
      {/* 狭幅では 3 面横並びが成立しないので、面切替タブ＋1 面表示にする（fw/mobile-ui-design.md §4.2）。 */}
      {singlePane && (
        <div style={paneTabs} data-testid="mpr-pane-tabs">
          {PANES.map((p) => (
            <button
              key={p.id}
              style={p.id === activePane ? paneTabOn : paneTab}
              onClick={() => setActivePane(p.id)}
              data-testid={`mpr-pane-${p.id}`}
            >
              {t(p.labelKey)}
            </button>
          ))}
        </div>
      )}
      {/* モバイルのタッチ操作: 1 本指ツール（スライス送り/W-L/Pan）を切替。ピンチ=Zoom は常時（§3.3）。 */}
      {singlePane && phase === "ready" && (
        <div style={paneTabs} data-testid="mpr-touch-tools">
          {([
            ["scroll", "mpr.touch.scroll"],
            ["wl", "mpr.touch.wl"],
            ["pan", "mpr.touch.pan"],
          ] as [MprTouchTool, string][]).map(([id, key]) => (
            <button
              key={id}
              style={id === touchTool ? paneTabOn : paneTab}
              onClick={() => setTouchTool(id)}
              data-testid={`mpr-touch-${id}`}
            >
              {t(key)}
            </button>
          ))}
        </div>
      )}
      <div style={bodyRow}>
      <div style={singlePane ? bodyStacked : show3d ? bodyGrid : body}>
        {/*
         * ⚠️ 1 面表示でも 3 つのビューポートは**必ずマウントしたまま**にする。
         * Crosshairs は 3 面が揃って初めて連動し、要素を外す/サイズ 0 にすると
         * cornerstone のリサイズが壊れる。非表示は visibility だけで行い、寸法は保つ。
         */}
        <Cell label={t("mpr.axial")} color="#00dc00" refEl={axialRef} overlay={overlays[VIEWPORT_IDS.axial]}
          stacked={singlePane} hidden={singlePane && activePane !== "axial"}
          onMove={(e) => onCellMove(VIEWPORT_IDS.axial, e)} onLeave={() => { setProbe(null); setHover(null); }}
          onKey={(e) => onCellKey(VIEWPORT_IDS.axial, e)} scheme={scheme}>
          {roiOverlay(VIEWPORT_IDS.axial, "axial", axialRef)}
          {pointOverlay(VIEWPORT_IDS.axial, axialRef)}
        </Cell>
        <Cell label={t("mpr.sagittal")} color="#dcdc00" refEl={sagittalRef} overlay={overlays[VIEWPORT_IDS.sagittal]}
          stacked={singlePane} hidden={singlePane && activePane !== "sagittal"}
          onMove={(e) => onCellMove(VIEWPORT_IDS.sagittal, e)} onLeave={() => { setProbe(null); setHover(null); }}
          onKey={(e) => onCellKey(VIEWPORT_IDS.sagittal, e)} scheme={scheme}>
          {roiOverlay(VIEWPORT_IDS.sagittal, "sagittal", sagittalRef)}
          {pointOverlay(VIEWPORT_IDS.sagittal, sagittalRef)}
        </Cell>
        <Cell label={t("mpr.coronal")} color="#00a0ff" refEl={coronalRef} overlay={overlays[VIEWPORT_IDS.coronal]}
          stacked={singlePane} hidden={singlePane && activePane !== "coronal"}
          onMove={(e) => onCellMove(VIEWPORT_IDS.coronal, e)} onLeave={() => { setProbe(null); setHover(null); }}
          onKey={(e) => onCellKey(VIEWPORT_IDS.coronal, e)} scheme={scheme}>
          {roiOverlay(VIEWPORT_IDS.coronal, "coronal", coronalRef)}
          {pointOverlay(VIEWPORT_IDS.coronal, coronalRef)}
        </Cell>
        {roiDialog && (
          <MprRoiDialog
            boxes={roiBoxes}
            selectedId={roiSelected}
            bounds={engineRef.current ? mprVolumeBounds(engineRef.current, VIEWPORT_IDS.axial) : null}
            onSelect={selectRoi3d}
            onChange={updateRoi3d}
            onRemove={removeRoi3d}
            onClose={() => setRoiDialog(false)}
          />
        )}
        {show3d && !singlePane && volume3dRef.current && (
          <Mpr3dPanel
            volumeId={volume3dRef.current.volumeId}
            scheme={scheme}
            point={cross3d}
            voi={voi3d}
            // いま 3 面に当たっている階調ではなく、シリーズの指定を渡す。VOI LUT は窓が表の区間のときだけ当たる。
            tone={engineRef.current?.getViewport(VIEWPORT_IDS.axial) ? mprDefaultTone(engineRef.current.getViewport(VIEWPORT_IDS.axial) as Parameters<typeof mprDefaultTone>[0]) : null}
            colors={mprPlaneColors(VIEWPORT_IDS)}
            onPick={moveTo}
            fusion={fusion}
          />
        )}
        {phase !== "ready" && (
          <div style={overlay}>
            <div style={overlayBox}>{busy ? t("mpr.loading") : message}</div>
          </div>
        )}
      </div>
      <AiSegPanel tiles={aiSeg.tiles} surface={aiSeg.surface} />
      {aiSeg.notice && <div role="status" style={noticeBox} data-testid="mpr-notice">{aiSeg.notice}</div>}
      </div>
      {phase === "ready" && phases && <MprPhaseBar director={phases.director} sources={phases.sources} defaultFps={phases.fps} />}
    </div>
  );
}

function Cell({
  label,
  color,
  refEl,
  overlay,
  stacked = false,
  hidden = false,
  onMove,
  onLeave,
  scheme = "biped",
  onKey,
  children,
}: {
  label: string;
  color: string;
  refEl: React.RefObject<HTMLDivElement>;
  overlay?: MprOverlay;
  /** 1 面表示: 3 面を重ねて配置する（寸法は全面のまま）。 */
  stacked?: boolean;
  /** 重ね配置のうち、いま表示しない面。**アンマウントも寸法 0 もしない**（上のコメント参照）。 */
  hidden?: boolean;
  onMove?: (e: React.MouseEvent<HTMLDivElement>) => void;
  onLeave?: () => void;
  /** キーボードのスライス送り（↑↓ / テンキー 8・2）。面をクリックしてフォーカスしてから効く。 */
  onKey?: (e: React.KeyboardEvent<HTMLDivElement>) => void;
  /** 方位ラベルの表記（四足なら文字を置き換える）。 */
  scheme?: OrientationScheme;
  /** ビューポートに重ねる描画（3D ROI など）。 */
  children?: React.ReactNode;
}) {
  const { t } = useI18n();
  const m = overlay?.markers ?? null;
  return (
    <div
      style={
        stacked
          ? { ...cellStacked, visibility: hidden ? "hidden" : "visible", zIndex: hidden ? 0 : 1 }
          : cell
      }
    >
      <div
        ref={refEl}
        style={vpEl}
        data-testid="mpr-viewport"
        // クリックでフォーカスが乗り、↑↓ / テンキー 8・2 が届くようにする。
        tabIndex={0}
        onContextMenu={(e) => e.preventDefault()}
        onMouseMove={onMove}
        onMouseLeave={onLeave}
        onKeyDown={onKey}
      />
      {children}
      <span style={{ ...cellLabel, color }}>{label}</span>
      {scheme === "quadruped" && (
        <span data-testid="orientation-scheme-badge" title={t("series.orientationScheme.badgeHelp")} style={{ ...cellLabel, color: "#ffd54f", top: 22 }}>
          {t("series.orientationScheme.badge")}
        </span>
      )}
      {overlay && overlay.total > 0 && (
        <span style={sliceLabel}>
          {overlay.slice + 1} / {overlay.total}
        </span>
      )}
      {m && (
        <>
          <span data-testid="mpr-marker-top" style={{ ...markTop }}>{relabel(m.top, scheme)}</span>
          <span data-testid="mpr-marker-bottom" style={{ ...markBottom }}>{relabel(m.bottom, scheme)}</span>
          <span data-testid="mpr-marker-left" style={{ ...markLeft }}>{relabel(m.left, scheme)}</span>
          <span data-testid="mpr-marker-right" style={{ ...markRight }}>{relabel(m.right, scheme)}</span>
        </>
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
const wlWrap: React.CSSProperties = { display: "flex", alignItems: "center", gap: 5, marginLeft: 8 };
const wlLabel: React.CSSProperties = { color: "#9aa6b2", fontSize: 12 };
const wlSelect: React.CSSProperties = {
  background: "#1b2126",
  color: "#e6eaee",
  border: "1px solid #2c343b",
  borderRadius: 5,
  fontSize: 12,
  padding: "2px 6px",
};
const toggleOff: React.CSSProperties = { ...wlSelect, marginLeft: 8, cursor: "pointer", padding: "2px 12px" };
const toggleOn: React.CSSProperties = { ...toggleOff, background: "#0b5cad", border: "1px solid #2f6db5", color: "#fff" };
const tiltChip: React.CSSProperties = {
  marginLeft: "auto",
  fontSize: 11,
  color: "#ffd27a",
  border: "1px solid #5a4a2a",
  background: "#2a220f",
  borderRadius: 4,
  padding: "1px 7px",
};
const readout: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 16,
  padding: "3px 12px",
  background: "#0d1013",
  borderBottom: "1px solid #23292f",
  fontSize: 12,
  fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
  color: "#c7d0d8",
  minHeight: 22,
};
const roItem: React.CSSProperties = { whiteSpace: "nowrap" };
const roKey: React.CSSProperties = { color: "#7f8b96", fontWeight: 600, margin: "0 4px 0 0" };
const roUnit: React.CSSProperties = { color: "#7f8b96", marginLeft: 4 };
const roHint: React.CSSProperties = { color: "#5a6672" };
/** 画像の並びと、右の AI 分割のパネル。 */
const noticeBox: React.CSSProperties = {
  position: "fixed", left: "50%", bottom: 16, transform: "translateX(-50%)", zIndex: 8000, maxWidth: "70%",
  background: "#1b2126", border: "1px solid #2c343b", borderRadius: 8, padding: "8px 16px", fontSize: 13,
};
/** 画像の並びと、右の AI 分割のパネル。 */
const bodyRow: React.CSSProperties = { flex: 1, display: "flex", minHeight: 0 };
const body: React.CSSProperties = { position: "relative", flex: 1, display: "flex", minHeight: 0 };
/** 3D パネルを開いたとき: 3 面と 3D の 2×2。 */
const bodyGrid: React.CSSProperties = {
  position: "relative",
  flex: 1,
  display: "grid",
  gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)",
  gridTemplateRows: "minmax(0, 1fr) minmax(0, 1fr)",
  gap: 1,
  background: "#23292f",
  minHeight: 0,
};
/** 1 面表示: 3 面を同じ場所に重ねる（display:flex にしない）。 */
const bodyStacked: React.CSSProperties = { position: "relative", flex: 1, minHeight: 0 };
const cell: React.CSSProperties = {
  position: "relative",
  flex: 1,
  minWidth: 0,
  minHeight: 0,
  background: "#000",
  borderRight: "1px solid #23292f",
};
/** 重ね配置のセル。**寸法は常に全面**（0 にすると cornerstone のリサイズが壊れる）。 */
const cellStacked: React.CSSProperties = { position: "absolute", inset: 0 };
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
const paneTabs: React.CSSProperties = {
  display: "flex",
  gap: 6,
  padding: "6px 8px",
  background: "#14181c",
  borderBottom: "1px solid #23292f",
};
const paneTab: React.CSSProperties = {
  flex: 1,
  minHeight: 44,
  border: "1px solid #2c343b",
  borderRadius: 8,
  background: "transparent",
  color: "#c7d0d8",
  fontSize: 13,
  cursor: "pointer",
};
const paneTabOn: React.CSSProperties = {
  ...paneTab,
  background: "#0b5cad",
  borderColor: "#2f6db5",
  color: "#fff",
};
// touchAction: none — 無いとタッチ端末で画像上のドラッグがページスクロールに奪われる
// （`fw/mobile-ui-design.md` §3.3）。マウス操作には影響しない。
const vpEl: React.CSSProperties = { position: "absolute", inset: 0, touchAction: "none" };
const cellLabel: React.CSSProperties = {
  position: "absolute",
  top: 6,
  left: 8,
  fontSize: 12,
  fontWeight: 600,
  textShadow: "0 0 3px #000",
  pointerEvents: "none",
};
const sliceLabel: React.CSSProperties = {
  position: "absolute",
  bottom: 6,
  left: 8,
  fontSize: 11,
  color: "#c7d0d8",
  textShadow: "0 0 3px #000",
  pointerEvents: "none",
};
const markBase: React.CSSProperties = {
  position: "absolute",
  color: "#e6eaee",
  fontSize: 12,
  fontWeight: 700,
  textShadow: "0 0 3px #000",
  pointerEvents: "none",
};
const markTop: React.CSSProperties = { ...markBase, top: 4, left: "50%", transform: "translateX(-50%)" };
const markBottom: React.CSSProperties = { ...markBase, bottom: 4, left: "50%", transform: "translateX(-50%)" };
const markLeft: React.CSSProperties = { ...markBase, left: 4, top: "50%", transform: "translateY(-50%)" };
const markRight: React.CSSProperties = { ...markBase, right: 4, top: "50%", transform: "translateY(-50%)" };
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
