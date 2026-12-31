/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { queryViewerCommand, applyPresentationToTiles, presentationToneLocked } from "./viewerCommands";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { getRenderingEngine, type Types } from "@cornerstonejs/core";
import { ToolGroupManager } from "@cornerstonejs/tools";
import { Viewer2D, ENGINE_ID, type ViewerOverlays, type RenderOverlay } from "./Viewer2D";
import { applyTransform, readTransform, FIT_TRANSFORM } from "./transform";
import { ToolIcon } from "../icons/ToolIcon";
import { UI_ICON_FILES } from "../icons/toolIcons";
import { buildSeriesLayout, buildLayoutFromDto, DEFAULT_AXES, type AxisSpec, type SeriesLayout } from "./seriesLayout";
import { nearestReal, nextRealLoop, realZs, stepReal } from "./realSlices";
import { moviePhaseIds } from "./movieExport";
import { concatHasGap, concatSourceAt, describeKept, restrictLayout, type ConcatOpened, type ZRange } from "./virtualLayout";
import CineControls from "./CineControls";
import { VideoViewer } from "./VideoViewer";
import { SrViewer } from "./SrViewer";
import { XaCalibrationDialog } from "./XaCalibrationDialog";
import { XaQlvDialog } from "./XaQlvDialog";
import { XaIvusSyncDialog } from "./XaIvusSyncDialog";
import { XaTimiDialog } from "./XaTimiDialog";
import { XaDsaDialog, type MaskRun } from "./XaDsaDialog";
import { ProgressBar } from "./ProgressBar";
import {
  buildAutoPhaseMaskPlan,
  releaseAutoPhaseWorker,
  type AutoPhaseProgress,
  type AutoPhaseResult,
} from "./xaAutoPhaseMask";
import { consumeXaTask, isFreshRequest, matchesRequest, onXaTaskRequest, pullXaTask } from "./xaTaskLaunch";
import { prewarmXaDataset, readXaCineSource, resolveXaFps, type XaCineSource, frameStartTimesMs} from "./xaCine";
import { readVoiWindow } from "./viewportRead";
import type { XaExportWindow } from "./xaFrameExport";
import { downloadBytes, exportFramesAsZip } from "./xaFrameExport";
import { encodeFramesMp4 } from "../api";
import { needsLogTransform } from "./dsa";
import {
  alignDsaOnEdges,
  autoAlignDsa,
  setDsaAutoAlign,
  setDsaLevelMatch,
  dsaImageId,
  dsaSessionState,
  dsaFramePlan,
  measureDsaResidual,
  measureDsaResidualAll,
  prepareDsaSession,
  readXaDsaTags,
  rebuildDsaMask,
  releaseDsaSession,
  setDsaLogarithmic,
  nudgeDsaRotation,
  nudgeDsaShift,
  setDsaFramePlan,
  setDsaMaskFrames,
  setDsaOnset,
  resetDsaRigid,
  setDsaShift,
  type DsaFramePlanEntry,
  type DsaShiftScope,
  type DsaSessionState,
} from "./dsaLoader";
import {
  buildSortMeta,
  computeZOrder,
  applySortToLayout,
  isIppMode,
  type SortMeta,
  type SortMode,
} from "./seriesSort";
import { registerSeriesCommands } from "./seriesCommands";
import {
  kForPoint,
  kToDepth,
  nativeSliceCenter,
  nearestNativeZ,
  pointWithDepth,
  REFORMAT_ORIENTATIONS,
  type ReformatOrientation,
} from "./reformat";
import { useReformatTile } from "./useReformatTile";
import type { Vec3 } from "./reslice";
import { emitToast } from "./toast";
import { imageLoader, metaData } from "@cornerstonejs/core";
import { ensureCornerstoneInitialized } from "./cornerstoneSetup";
import { registerSegGeometryFromLayout } from "./segMetadata";
import { registerSliceSync, publishSlice, setSliceSyncConfig, type SliceSyncState } from "./sliceSync";
import { registerCrossPointTile, bumpCrossPoint } from "./crossPoint";
import { computeSliceSpacing } from "./imageInfo";
import {
  thickSlabThicknessesFor,
  isThickSlabAvailable,
  isOriginalThickness,
  slicesPerStepOf,
  digitalCountOf,
  digitalToFractionalOriginalZ,
  digitalToNativeZ,
  originalToDigitalZ,
  registerThickSlabSession,
  thickSlabImageId,
} from "./thickSlab";
import { SLAB_PROJECTIONS, defaultSlabThickness, type SlabProjection } from "./slabPresets";
import { frameOfImageId, imageIdForInstance, sopFromImageId, sopUidFromImageId, xaSourceUrlOf, type ViewerMode } from "./imageId";
import { getCachedKeyImages, isKey, keyIndices, loadKeyImages, neighborIndex, subscribeKeyImages } from "./keyImageStore";
import { XaPresentationDialog } from "./XaPresentationDialog";
import type { PresentationDisplay, PresentationPlan } from "./xaPresentationApply";
import { voiInputSigned } from "./voiLut";
import {
  ensureXaCalibrationsLoaded,
  persistXaUserCalibration,
} from "./xaCalibrationPersistence";
import { advanceAnchor, sliceStepsFromDrag } from "./touchScroll";
import { createWheelStepper } from "./wheelScroll";
import { isSliceNavigationLocked, useSliceNavigationLocked } from "./sliceNavigationLock";
import { registerRevealSeries, subscribeRoiReveal } from "./roiReveal";
import { resolveImageId, sopIndex } from "./roiRestore";
import { isInsideViewerOverlay } from "./viewerOverlay";
import { installDebugApi, countStackSwap } from "./debugApi";
import { matchesCombo, matchesShortcut } from "../shortcuts/registry";
import { apiBase, fetchSeriesLayout, type Instance, type SeriesLayoutDto } from "../api";
import { classifySeriesDisplay, isVideoInstance } from "./seriesRenderable";
import { isUsCine } from "./cineKind";
import { registerViewerTargetInfo } from "./viewerCommands";
import { fetchSettings } from "../settings/settingsApi";
import { parseSchemeSetting, resolveScheme, type OrientationSchemeSetting } from "./orientationScheme";
import { readAnatomicalOrientationType } from "./orientationSchemeIo";
import { useI18n } from "../i18n/i18n";
import { FourDNavigator } from "./FourDNavigator";
import { missingCells, navigatorAvailability } from "./navigatorMatrix";
import { LoadingSpinner } from "./LoadingSpinner";
import { IndexJump } from "./IndexJump";
// 副作用インポート: このウィンドウが保持するマスクを、他ウィンドウからのウィンドウ間同期要求
// （BroadcastChannel）に応答できるよう即座に待ち受け開始する（`fw/mask-driven-pipelines-gap-analysis.md` 課題#1）。
import "./maskBridge";

interface OverlayState extends Required<ViewerOverlays> {
  roi: boolean;
}

/** グリッドセルの高さ(px)。 */
const CELL_HEIGHT = 200;
/** これを超えるスライス数で GridView に切替える際は確認する（描画負荷が大きいため）。 */
const GRID_WARN_THRESHOLD = 100;

/**
 * シリーズ管理コントローラ。画像表示パネル(Viewer2D)を内包し、スライス送り（スライダー/キー/
 * ホイール）・シネ再生・オーバーレイ On/Off・5D(ZCT) の次元切替を担う。
 *
 * <p>シリーズ全体での Zoom/Pan/コントラスト(WW/WL)/回転/反転は、同一スタック内では
 * Viewer2D（StackViewport）が自動的に維持する。
 */
/** 参照同一性を保つための空配列（毎回新しい [] を渡すと Viewer2D が組み直す）。 */
const EMPTY_IMAGE_IDS: string[] = [];

export function SeriesViewer({
  instances,
  mode,
  studyUid,
  seriesUid,
  fillHeight = false,
  showControls: showControlsProp = true,
  scaleBar = false,
  onShowControlsChange,
  syncEnabled = false,
  referenceLinesEnabled = false,
  referenceLabel,
  commandKey,
  patientKey,
  seriesLabel,
  onDimChange,
  renderFusionOverlay,
  acceptsTaskLaunch = false,
  chrome = true,
  range,
  onRangeEdit,
  onRangeClear,
  concat,
  layoutOverride,
}: {
  instances: Instance[];
  mode: ViewerMode;
  studyUid: string;
  seriesUid: string;
  /** タイル表示用: 親コンテナの高さに追従する（flex:1 レイアウト）。 */
  fillHeight?: boolean;
  /**
   * 画像下のツールパネル（Viewer2D の操作バー＋スライダー/ThickSlab/オーバーレイ行）を表示するか。
   * false にするとパネルを畳んで画像領域を全高まで拡張する。複数タイル比較時に全タイルで false に
   * すれば、次元数（C/T スライダーの有無）に依らず全タイルが同一サイズの画像パネルになる。
   * 既定 true（単独表示・StudyList では従来どおり）。
   */
  showControls?: boolean;
  /** 画像の右に値スケールバー（W/L 窓のカラーバー）の固定幅列を出す。Viewer2D へそのまま渡す。 */
  scaleBar?: boolean;
  /**
   * 指定すると開閉は**親が持つ**（制御モード）: 開閉の正は `showControls`、ボタンは本関数を呼ぶ。
   * 2D ビューアのタイルが、Fusion バーなど画像外の部品を同じ開閉に束ねるのに使う。
   * 未指定なら内部 state（`showControls` は初期値・追従元）。
   */
  onShowControlsChange?: (open: boolean) => void;
  /** シリーズ Sync: このタイルの Sync トグルが ON か。ON かつ SliderView 時のみ同期に参加。 */
  syncEnabled?: boolean;
  /** リファレンスライン: 他シリーズの現在スライス面の交差線をこのビューに描画する。 */
  referenceLinesEnabled?: boolean;
  /** リファレンスラインの凡例に使うシリーズ名。 */
  referenceLabel?: string;
  /** 画面メニュー/ツールバーからの一括コマンドのキー（= tileId）。 */
  commandKey?: string;
  /** ROI/Mask 紐付け用: 患者キー・シリーズ表示名。 */
  patientKey?: string;
  seriesLabel?: string;
  /** 現在表示中の Z/C/T インデックス変化を上位に通知（Fusion の初期 C/T 引き継ぎ・Histogram の初期 Z/C/T 用）。 */
  onDimChange?: (c: number, t: number, z: number) => void;
  /** Fusion オーバーレイ。スライダー表示時に base 画像へ重ねて描画する（GridView では無効）。 */
  renderFusionOverlay?: RenderOverlay;
  /**
   * タスク・ランチャー（A13-2）からの依頼を引き受けるか。**2D ビューアのタイルだけ true**。
   *
   * <p>🚨 既定 false なのは、`StudyList` のプレビューも同じ `SeriesViewer` だからである。
   * これを付けないと**メインウィンドウのプレビューが依頼を先に引き取り**、
   * 開いたばかりの 2D ビューアには何も起きない（実機検証で実際にこうなった）。
   */
  acceptsTaskLaunch?: boolean;
  /** false で Viewer2D の状態バー・操作バーを隠す（ポータブル版が自前の UI を使う）。既定 true。 */
  chrome?: boolean;
  /** 開く範囲（法線方向の mm か Z 番号）。指定すると全体のうち範囲の断面だけを表示する（DB・ファイルは変えない）。 */
  range?: ZRange;
  /** 範囲つきで開いているときの「範囲を変える」。 */
  onRangeEdit?: () => void;
  /** 範囲つきで開いているときの「全体を開く」。 */
  onRangeClear?: () => void;
  /** 連結して開いたタイル。レイアウトは取得済み（各シリーズのレイアウトを呼び出し側で連結した結果）なので、取得し直さない。 */
  concat?: ConcatOpened;
  /** 一時シリーズ（プラグインが計算した値）の仮想レイアウト。指定すると backend からレイアウトを取らない。 */
  layoutOverride?: SeriesLayout;
}) {
  const { t } = useI18n();
  // ツールパネルの開閉。未制御のときは親の showControls を初期値・追従元にし（一括開閉は親が上書き）、
  // タイル単位のトグルボタンでも切り替える。制御モード（onShowControlsChange あり）では親の値が正。
  const [innerOpen, setInnerOpen] = useState(showControlsProp);
  useEffect(() => { setInnerOpen(showControlsProp); }, [showControlsProp]);
  const controlsOpen = onShowControlsChange ? showControlsProp : innerOpen;
  const toggleControls = () => (onShowControlsChange ? onShowControlsChange(!controlsOpen) : setInnerOpen((v) => !v));
  const showControls = controlsOpen;
  // XA のシネ（CineControls）は再生中。パネルを畳んでも再生は続くので、開閉ボタンに印を出す。
  const [cinePlaying, setCinePlaying] = useState(false);
  // automator（自律検証ツール）用デバッグAPI。dev ビルドのみ、冪等（fw/HANDOFF.md 参照なし・
  // automator/checklist/10-viewer2d-core.md 参照）。
  useEffect(() => { installDebugApi(); }, []);
  const imageIds = useMemo(
    () => instances.map((i) => imageIdForInstance(mode, i.sopInstanceUid, studyUid, seriesUid)),
    [instances, mode, studyUid, seriesUid],
  );
  const fallback = useMemo(() => buildSeriesLayout(imageIds), [imageIds]);

  // backend の ZCT レイアウト（IPP→Z / Temporal→T / Echo・Bvalue→C / モザイク Z×T）。
  // 取得まで/失敗時は単一次元。
  const [baseLayout, setBaseLayout] = useState<SeriesLayout>(fallback);
  // backend レイアウトが解決したか（then/catch=finally で true）。解決までは Viewer をマウントせず、
  // モザイク/マルチフレームの「生画像1枚（＝モザイクグリッド）が一瞬見えてから分解パネルへ遷移」を防ぐ。
  // フォールバック（imageIdForInstance=生インスタンス）はモザイクだと必ず生グリッドを描くため、
  // instances 数に依らず解決待ちにする。レイアウトはメタデータのみで高速（実測 ~45ms）なので、
  // 通常シリーズも Viewer 自身の初期ロード内に収まり体感差はほぼ無い。ハング対策に安全タイムアウトあり。
  const [layoutReady, setLayoutReady] = useState(false);
  // 断面の向き切替のメモリ予測用（構築の前に必要量を見積もる）。取得できなければ null（予測せず二段目だけで守る）。
  const layoutDtoRef = useRef<SeriesLayoutDto | null>(null);
  // Z 並べ替え（InstanceNumber / IPP, 昇順・降順）。null=backend 既定順（IPP 昇順）。
  const [sortMode, setSortMode] = useState<SortMode | null>(null);
  const [sortMeta, setSortMeta] = useState<SortMeta | null>(null);
  useEffect(() => {
    setBaseLayout(fallback);
    setLayoutReady(false);
    // シリーズが変わったら並べ替え状態をリセット。
    setSortMode(null);
    setSortMeta(null);
    if (concat) {
      // 連結は位置の昇順に並べ済み。並べ替え（sortMeta）は単一シリーズの添字が前提なので持たない。
      setBaseLayout(concat.layout);
      setLayoutReady(true);
      return;
    }
    if (layoutOverride) {
      // 一時シリーズは保管庫に無い（backend に問い合わせると 404）。仮想レイアウトをそのまま使う。
      setBaseLayout(layoutOverride);
      setLayoutReady(true);
      return;
    }
    let cancelled = false;
    fetchSeriesLayout(studyUid, seriesUid)
      .then((dto) => {
        if (cancelled) return;
        const built = buildLayoutFromDto(dto, mode, studyUid, seriesUid);
        if (built) {
          layoutDtoRef.current = dto;
          setBaseLayout(built);
          setSortMeta(buildSortMeta(dto, instances, built.normal ?? null));
          // セグメンテーション labelmap 生成の画素プリロード撤廃用に、backend 幾何を
          // メタデータプロバイダへ登録（fw/segmentation-tools-design.md §3.4）。
          registerSegGeometryFromLayout(dto, built, seriesUid);
        }
      })
      .catch(() => {
        /* フォールバックのまま */
      })
      .finally(() => {
        if (!cancelled) setLayoutReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, [studyUid, seriesUid, fallback, mode, instances, concat, layoutOverride]);

  // 安全網: レイアウト取得がハング/極端に遅い場合でも、一定時間で Viewer 描画へ進む
  // （その場合はフォールバック描画＝従来挙動）。通常は 45ms 程度で解決し先に ready になる。
  useEffect(() => {
    if (layoutReady) return;
    const id = window.setTimeout(() => setLayoutReady(true), 1000);
    return () => window.clearTimeout(id);
  }, [layoutReady, studyUid, seriesUid]);

  // 表示用レイアウト = 既定順に Z 並べ替えを適用（C/T 割当は保持）。
  const sortedLayout = useMemo(() => {
    if (!sortMode || !sortMeta) return baseLayout;
    return applySortToLayout(baseLayout, computeZOrder(sortMeta, sortMode));
  }, [baseLayout, sortMode, sortMeta]);
  // 範囲つきで開く: 並べ替え（全 Z の添字基準）のあとに mm 区間で絞る。レイアウト解決前は IPP が無いので掛けない。
  const restricted = useMemo(
    () => (range && layoutReady ? restrictLayout(sortedLayout, range) : null),
    [range, layoutReady, sortedLayout],
  );
  const rangeFailure = restricted && !restricted.ok ? restricted.reason : null;
  const layout = restricted && restricted.ok ? restricted.layout : sortedLayout;
  const rangeInfo = restricted && restricted.ok ? describeKept(restricted.keptZ, restricted.total) : null;

  const [z, setZ] = useState(0);
  const [c, setC] = useState(0);
  const [tIdx, setTIdx] = useState(0);
  const [overlays, setOverlays] = useState<OverlayState>({
    text: true,
    caliper: true,
    orientation: true,
    roi: false,
  });
  // シネ再生は Z/C/T それぞれ独立。各次元のインデックスをループ送りする。
  const [playZ, setPlayZ] = useState(false);
  // 解析中（QCA 等）はフレームを固定する。スライダー・シネ・ホイール・キーの**全部**を止める
  // ——1 つでも残すと、そこから裏でフレームが動いて数値と画像が食い違う。
  const navLocked = useSliceNavigationLocked();
  const [playC, setPlayC] = useState(false);
  const [playT, setPlayT] = useState(false);
  // シネ速度は環境設定 viewer.cineFps から（既定 10）。
  const [fps, setFps] = useState(10);
  // 方位ラベルの表記（人／四足）。設定 viewer.anatomicalOrientation（既定 auto＝タグに従う）。
  const [schemeSetting, setSchemeSetting] = useState<OrientationSchemeSetting>("auto");
  useEffect(() => {
    fetchSettings()
      .then((m) => {
        setSchemeSetting(parseSchemeSetting(m["viewer.anatomicalOrientation"]));
        const v = Number(m["viewer.cineFps"]);
        if (Number.isFinite(v) && v >= 1) setFps(v);
        // シリーズ Sync の方式（座標/単純）と許容半径(mm)をグローバル coordinator に反映。
        const coord = m["viewer.coordinateSync"] !== "false"; // 既定 true
        const margin = Number(m["viewer.coordinateSyncMargin"]);
        setSliceSyncConfig(coord ? "coordinate" : "simple", Number.isFinite(margin) ? margin : 2.5);
      })
      .catch(() => {
        /* 既定のまま */
      });
  }, []);
  const [gridCols, setGridCols] = useState(0); // 0=Slider(SingleGridView), >0=Grid(FilmGrid) 列数

  // ── 軸の提示とスタック軸（fw/angio-design.md §5.7）───────────────────────────
  // 「スタック」= Viewer2D に渡す imageIds ＝ホイール送り/Grid/プリフェッチの単位。
  // 既定は Z（CT/MR）。XA シネは T（フレーム）で、その場合 z 状態＝フレーム位置・
  // tIdx 状態＝ラン選択、という**役割の入れ替え**だけで既存の送り機構がそのまま効く。
  const axes: { z: AxisSpec; c: AxisSpec; t: AxisSpec } = layout.axes ?? DEFAULT_AXES;
  const isFrameStack = layout.stackAxis === "t" && typeof layout.tStack === "function";
  /** US（心エコー等）のシネ。XA 用の操作行（DSA・XA 解析など）は出さない。 */
  const usCine = isFrameStack && isUsCine(axes.z.kind, instances);
  /** スタック軸の提示（スライダーのラベル・種別）。 */
  const stackAxisSpec = isFrameStack ? axes.t : axes.z;
  /** スタック以外のもう 1 本（frame-stack ならラン、通常なら T=時相）。 */
  const otherAxisSpec = isFrameStack ? axes.z : axes.t;
  const otherCount = isFrameStack ? layout.nZ : layout.nT;
  /** もう一方の軸の現在位置（frame-stack ではラン番号、通常は T）。状態は tIdx を共用する。 */
  const otherIdx = Math.min(Math.max(0, tIdx), Math.max(0, otherCount - 1));

  const cc = Math.min(Math.max(0, c), layout.nC - 1);
  const tc = isFrameStack ? 0 : otherIdx;
  const zStack = isFrameStack ? (layout.tStack?.(otherIdx, cc) ?? []) : layout.zStack(cc, tc);
  const nZ = zStack.length;
  // zStack は layout.zStack が毎レンダ新配列を返すため、依存キーは (layout, cc, tc/otherIdx) で安定化する。
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const zStackKey = useMemo(() => zStack.join("|"), [layout, cc, tc, otherIdx, isFrameStack]);
  // AnatomicalOrientationType（0010,2210）。画像を 1 枚読んでからでないとデータセットが無いので、読み込みを待つ。
  // 断面・ThickSlab の合成 imageId からは読めないので、必ず元の（ネイティブの）先頭画像から読む。
  const nativeFirstId = zStack[0] ?? null;
  // 動画（ビデオの転送構文）は画像として読めない。読もうとすると Cornerstone の内部で未捕捉の拒否（{error, dataSet}）が出る
  // （配布物の「画面に未捕捉エラーが出ていない」検査が落ちた）ので、画像としては読まない。
  const firstIsVideo = instances.length > 0 && isVideoInstance(instances[0]);
  const [anatTag, setAnatTag] = useState<string | null>(null);
  useEffect(() => {
    setAnatTag(null);
    if (!nativeFirstId || firstIsVideo) return;
    let cancelled = false;
    void (async () => {
      try {
        await ensureCornerstoneInitialized();
        await imageLoader.loadAndCacheImage(nativeFirstId);
      } catch {
        /* 読めなければタグ無し（人の語） */
      }
      if (!cancelled) setAnatTag(readAnatomicalOrientationType(nativeFirstId));
    })();
    return () => {
      cancelled = true;
    };
  }, [nativeFirstId, firstIsVideo]);
  const orientationScheme = resolveScheme(schemeSetting, anatTag);
  const orientationSchemeRef = useRef(orientationScheme);
  orientationSchemeRef.current = orientationScheme;

  // マルチチャンネル / 動画(ビデオ UID) / スライス1枚 では GridView を無効化。
  // XA シネはスタック＝フレームなので Grid は「フレーム一覧」として意味が通る（無効化しない）。
  const hasVideo = useMemo(
    () => instances.some((i) => isVideoInstance(i)),
    [instances],
  );
  // どの表示器へ振り分けるか（image / video / videoUnavailable）。判定は
  // StudyList と同じく**先頭インスタンスの SOP Class と転送構文**で行う（H.264 の US Multi-frame は
  // SOP Class 上ふつうの画像なので、転送構文を見ないと真っ黒になる）。`hasVideo` は
  // 「1 つでも動画が混ざるか」で GridView 無効化などのガード用。役割が違うので別に持つ。
  const display = classifySeriesDisplay(instances, mode);
  const videoInstances = useMemo(
    () => instances.filter((i) => isVideoInstance(i)),
    [instances],
  );
  const gridDisabled = layout.nC > 1 || hasVideo || nZ <= 1;
  const gridOn = gridCols > 0 && !gridDisabled;
  // 4D ナビゲータ（時相 × スライスの行列）。開けるのは時相が 2 つ以上あるときで、Grid とは同時に開かない。
  const [navOpen, setNavOpen] = useState(false);
  const navAvail = navigatorAvailability(layout, hasVideo);
  const navOn = navOpen && navAvail.ok && !gridOn;
  // Grid・ナビゲータの表示中は、スライダー・ホイール送り・ThickSlab・同期を使わない。
  const stackHidden = gridOn || navOn;

  // ── ThickSlab（デジタルスライス厚）─ 2D Slice(SliderView) のみ。動画(MPEG含む)/単一スライス/
  //    カラーでは無効。実スライス厚に一致する厚みを選ぶと Original（合成しない）。─────────────
  const [thickSlabOn, setThickSlabOn] = useState(false);
  const [thickSlabMm, setThickSlabMm] = useState<number>(2.0);
  // 投影方式（AVG=従来の平均 / MIP / MINIP）。Slab MIP（fw/slab-mip-design.md）。
  const [thickSlabProj, setThickSlabProj] = useState<SlabProjection>("AVG");
  const [spacingZ, setSpacingZ] = useState<number | null>(null);
  // スタックが空間スライスでない（XA のフレーム軸など）なら ThickSlab の概念が無い → 行ごと隠す。
  const spatialStack = stackAxisSpec.kind === "slice";
  /**
   * 血管内画像（IVUS / OCT）か。**モダリティで分岐しない**——backend が付けた
   * 軸の提示で判定する（§5.7 の「UI に『XA なら…』の分岐を撒かない」）。
   */
  const isPullbackSeries = axes.z.kind === "pullback";
  // 隙間のある連結では、Slab のまとまりが撮っていない範囲を含む厚みになるので使わせない。
  const gappedConcat = concatHasGap(concat?.joints);
  const thickAvailable = spatialStack && isThickSlabAvailable({ hasVideo, nZ }) && !stackHidden && !gappedConcat;

  // 実スライス間隔(mm)を先頭2枚の IOP/IPP から算出（デジタル枚数換算・厚み範囲に使う）。
  const spacingDep = `${spatialStack ? 1 : 0}|${nZ}|${zStack[0] ?? ""}|${zStack[1] ?? ""}`;
  useEffect(() => {
    if (!spatialStack || nZ < 2) {
      setSpacingZ(null);
      return;
    }
    let cancelled = false;
    computeSliceSpacing(zStack[0], zStack, undefined)
      .then((r) => {
        if (!cancelled) setSpacingZ(r.spacing);
      })
      .catch(() => {
        if (!cancelled) setSpacingZ(null);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spacingDep]);

  const thickOriginal = spacingZ != null && isOriginalThickness(thickSlabMm, spacingZ);
  const effectiveThick =
    thickSlabOn && thickAvailable && spacingZ != null && spacingZ > 0 && thickSlabMm > 0 && !thickOriginal;
  const slicesPerStep = effectiveThick ? slicesPerStepOf(thickSlabMm, spacingZ!) : 1;
  const digitalCount = effectiveThick ? digitalCountOf(nZ, slicesPerStep) : nZ;

  // ── 断面の向き（軸位・冠状・矢状。fw/reformat-tile-design.md）────────────────────
  // 要求した向き（orientation）と、実際に表示している向き（reformat.shown）は別: 構築が済むまでは原画像を出し続ける。
  const [orientation, setOrientation] = useState<ReformatOrientation>("native");
  /** 利用者の操作か（true なら予算超過で確認を出す。AI 経由は false＝確認なしで拒否）。 */
  const interactiveRef = useRef(true);
  const reformat = useReformatTile({
    orientation,
    seriesUid,
    mode,
    display,
    layout,
    cc,
    tc,
    zStack,
    zStackKey,
    thickSlab: effectiveThick,
    grid: gridOn,
    // Fusion・フィルタ層・プラグインのオーバーレイは原画像の面に合わせて描くので、断面とは重ねられない。
    overlay: renderFusionOverlay != null,
    concat: concat != null,
    range: range != null,
    virtualLayout: layoutOverride != null,
    getLayoutDto: () => layoutDtoRef.current,
    interactiveRef,
    t18n: t,
    onFailure: (reason) => {
      setOrientation("native");
      emitToast(t(`series.reformat.fail.${reason}`));
    },
  });
  const reformatOn = reformat.shown;
  /** 断面の表示中は ThickSlab・Grid を使わせない（排他）。 */
  const thickUiAvailable = thickAvailable && !reformatOn;
  // 送り(スライダー/キー/ホイール/シネ/同期)の母数。断面はその向きの枚数、ThickSlab ON はデジタル枚数、OFF はネイティブ枚数。
  const activeCount = reformatOn ? reformat.geom!.count : effectiveThick ? digitalCount : nZ;

  // T/C に欠けた位置（刻みの違う相など）があるシリーズは、送り・再生・スライダーを実画像のある Z だけで巡る
  // （ブランクを挟むとちらつく）。ThickSlab・frame-stack は従来どおり全 Z。null = 従来どおり。
  const realList = useMemo(
    () => (isFrameStack || effectiveThick || reformatOn ? null : realZs(layout, cc, tc)),
    [layout, cc, tc, isFrameStack, effectiveThick, reformatOn],
  );
  const zc = Math.min(Math.max(0, z), activeCount - 1);
  // 現在位置に対応するネイティブ Z（currentImageId・ippAt・onDimChange・参照線に使う）。
  // 断面の表示中は z が断面の番号なので、原画像の Z は切り替えた時点のものを保つ（断面の番号と取り違えない）。
  const [heldNativeZ, setHeldNativeZ] = useState(0);
  const nativeZ = reformatOn ? Math.min(Math.max(0, heldNativeZ), Math.max(0, nZ - 1)) : effectiveThick ? digitalToNativeZ(zc, slicesPerStep, nZ) : zc;

  // 位置の持ち方: 表示位置は患者座標の 1 点 P（LPS mm）。向きを替えるときは法線方向の成分（深さ）だけを面ごとに入れ替え、
  // スライス番号は持ち越さない。原画像へ戻るときは、P に最も近いスライスへ戻る。
  const viewPointRef = useRef<Vec3 | null>(null);
  const zRawRef = useRef(z); zRawRef.current = z;
  const prevShownRef = useRef<{ key: string; geom: import("./reformat").ReformatGeom | null }>({ key: "native", geom: null });
  const nativeCenterAt = (zn: number): Vec3 | null => {
    const ipp = layout.ippAt?.(zn);
    if (!ipp) return null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const pl: any = zStack[zn] ? metaData.get("imagePlaneModule", zStack[zn]) : null;
    if (!pl) return ipp;
    const rowPs = Number(pl.rowPixelSpacing ?? pl.pixelSpacing?.[0] ?? 1);
    const colPs = Number(pl.columnPixelSpacing ?? pl.pixelSpacing?.[1] ?? 1);
    return nativeSliceCenter(ipp, pl.imageOrientationPatient, Number(pl.rows ?? 1), Number(pl.columns ?? 1), [rowPs, colPs]);
  };
  useEffect(() => {
    const prev = prevShownRef.current;
    const key = reformat.shownKey;
    if (key === prev.key) return;
    const g = reformat.geom;
    let p: Vec3 | null;
    if (prev.geom) {
      const base = viewPointRef.current ?? nativeCenterAt(heldNativeZ);
      p = base ? pointWithDepth(base, prev.geom.layout.normal, kToDepth(prev.geom, zRawRef.current)) : null;
    } else {
      p = nativeCenterAt(zRawRef.current);
    }
    if (!prev.geom && g) setHeldNativeZ(zRawRef.current);
    viewPointRef.current = p;
    prevShownRef.current = { key, geom: g };
    if (g) {
      setZ(p ? kForPoint(g, p) : Math.floor(g.count / 2));
    } else {
      const n = layout.normal;
      const ipps = Array.from({ length: nZ }, (_, zn) => layout.ippAt?.(zn) ?? null);
      const back = p && n ? nearestNativeZ(ipps, n, p) : null;
      setZ(back ?? heldNativeZ);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reformat.shownKey]);
  // シリーズが替わったら原画像へ戻す。使えなくなった（ThickSlab・Grid を入れた等）ときも戻す。
  useEffect(() => {
    setOrientation("native");
    viewPointRef.current = null;
  }, [seriesUid]);
  useEffect(() => {
    if (orientation !== "native" && !reformat.availability.ok) setOrientation("native");
  }, [orientation, reformat.availability]);
  const requestOrientation = (o: ReformatOrientation, interactive: boolean): void => {
    if (o === orientationRef.current) return;
    if (o !== "native") {
      const av = reformatAvailRef.current;
      if (!av.ok) {
        emitToast(t(`series.reformat.off.${av.reason}`));
        return;
      }
    }
    interactiveRef.current = interactive;
    setOrientation(o);
  };
  const orientationRef = useRef(orientation); orientationRef.current = orientation;
  const reformatAvailRef = useRef(reformat.availability); reformatAvailRef.current = reformat.availability;
  const reformatStateRef = useRef({ shown: false, orientation: "native" as ReformatOrientation, loading: false, count: 0 });
  reformatStateRef.current = {
    shown: reformatOn,
    orientation: reformatOn ? orientation : "native",
    loading: reformat.loading,
    count: reformatOn ? reformat.geom!.count : nZ,
  };

  // ThickSlab セッション登録 → 合成 imageId 配列（graphy-thickslab:）。パラメータが同じなら
  // 同一トークン＝配列安定＝StackViewport を再初期化しない。
  const thickToken = useMemo(() => {
    if (!effectiveThick) return null;
    return registerThickSlabSession({
      seriesUid,
      c: cc,
      t: tc,
      thicknessMm: thickSlabMm,
      spacingZmm: spacingZ!,
      nativeIds: zStack,
      projection: thickSlabProj,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveThick, seriesUid, cc, tc, thickSlabMm, spacingZ, zStackKey, thickSlabProj]);
  const thickImageIds = useMemo(() => {
    if (!thickToken) return null;
    return Array.from({ length: digitalCount }, (_, dz) => thickSlabImageId(thickToken, dz));
  }, [thickToken, digitalCount]);
  // Viewer2D に渡す実表示スタック（ThickSlab ON なら合成 imageId、OFF なら native）。
  // DSA ON（フレーム軸）のときは graphy-dsa: の合成 imageId に差し替える。
  // 版番号を imageId に混ぜることで、シフト/マスクを変えたら別 imageId ＝ 再合成になる。
  // ── DSA（サブトラクション）─ フレーム軸（XA/XRF）のときだけ（fw/angio-design.md §6）────
  const [dsaOn, setDsaOn] = useState(false);
  const [dsaToken, setDsaToken] = useState<string | null>(null);
  const [dsaState, setDsaState] = useState<DsaSessionState | null>(null);
  const [dsaResidual, setDsaResidual] = useState<number | null>(null);
  // 合成パラメータ（シフト・マスク）を変えたら imageId を作り直して再合成させるための版番号。
  const [dsaVersion, setDsaVersion] = useState(0);
  const [dsaBusy, setDsaBusy] = useState(false);
  // 校正 / QCA ダイアログ（fw/angio-design.md §7.3 / §8）。
  const [calibDialogOpen, setCalibDialogOpen] = useState(false);
  const [qlvDialogOpen, setQlvDialogOpen] = useState(false);
  const [ivusDialogOpen, setIvusDialogOpen] = useState(false);
  const [timiDialogOpen, setTimiDialogOpen] = useState(false);
  const [dsaDiagOpen, setDsaDiagOpen] = useState(false);
  const [dsaResiduals, setDsaResiduals] = useState<number[] | null>(null);
  const [dsaResidualProgress, setDsaResidualProgress] = useState<{ done: number; total: number } | null>(null);
  // ── 診断ダイアログを開いたら、全フレームの残差を測る（§6.14）──────────
  // 🔑 「うまくいっているか」の答えはこれ。開いたときだけ走らせ、DSA を触ったら測り直す。
  useEffect(() => {
    if (!dsaDiagOpen || !dsaToken) { setDsaResiduals(null); setDsaResidualProgress(null); return; }
    let cancelled = false;
    setDsaResiduals(null);
    setDsaResidualProgress({ done: 0, total: 0 });
    void measureDsaResidualAll(
      dsaToken,
      (done, total) => { if (!cancelled) setDsaResidualProgress({ done, total }); },
      () => cancelled,
    ).then((r) => {
      if (cancelled) return;
      setDsaResiduals(r);
      setDsaResidualProgress(null);
    });
    return () => { cancelled = true; };
  }, [dsaDiagOpen, dsaToken, dsaVersion]);

  /** 診断に出す「いま効いている計画」。DSA を触るたびに取り直す。 */
  const dsaPlanEntries = useMemo(
    () => (dsaToken ? dsaFramePlan(dsaToken) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [dsaToken, dsaVersion, dsaDiagOpen],
  );
  /** ずらしを当てる範囲（§6.4 の 3 択）。既定はラン全体＝従来の挙動。 */
  const [dsaScope, setDsaScope] = useState<DsaShiftScope>("all");
  /** エッジ合わせで回転も探すか。既定 OFF（自由度を上げると見たい差を消す）。 */
  /**
   * 自動同位相 DSA の状態（§6.8）。DSA を ON にしたら自動で走る。
   * 🔴 **失敗したら計画を入れず、理由を出して従来の単一マスクのままにする。**
   */
  const [autoPhase, setAutoPhase] = useState<
    { status: "running"; progress: AutoPhaseProgress } | { status: "done"; result: AutoPhaseResult } | null
  >(null);
  /** 表示状態（GSPS）の読み込み（§14.1）。 */
  const [prDialogOpen, setPrDialogOpen] = useState(false);
  /**
   * DSA を後から立ち上げて当てるための保留分。
   * 🚨 DSA のセッションは非同期に張られるので、**token が来てから**マスクとシフトを当てる。
   * 当てる前に「適用しました」と出すと、DSA だけ効いていない状態を成功と読ませてしまう。
   */
  // 表示状態の指定のうち、DSA の表示ができてから当てるもの。
  const [pendingPresentation, setPendingPresentation] = useState<{ dsa: PresentationPlan["dsa"]; display: PresentationDisplay } | null>(null);
  // 空間校正の確定/解除は imageId を変えないため、Viewer2D にメタデータを読み直させる鍵。
  const [calibVersion, setCalibVersion] = useState(0);
  // 保存済みの空間校正を戻す（§7.4）。戻ったら表示（スケールバー・計測ラベル）を作り直す。
  useEffect(() => {
    let cancelled = false;
    ensureXaCalibrationsLoaded()
      .then((n) => {
        if (!cancelled && n > 0) setCalibVersion((v) => v + 1);
      })
      .catch(() => {
        /* 取れなくても表示は続ける（校正が無い状態＝px 表示で安全側） */
      });
    return () => {
      cancelled = true;
    };
  }, []);
  // 連番 PNG エクスポート（fw/angio-design.md §14.3）。
  const [exportBusy, setExportBusy] = useState(false);
  const [exportDone, setExportDone] = useState(0);

  // タスク・ランチャー（A13-2）からの「このシリーズでこの解析を開け」を受ける。
  // 🚨 **宛先と鮮度は受け手が判定する**（`viewer/xaTaskLaunch.ts`）。タイルは複数開けるので、
  //    判定を省くと**依頼したのとは別のシリーズで解析ダイアログが開く**。
  useEffect(() => {
    // プレビュー（`StudyList`）は依頼を引き受けない。上の `acceptsTaskLaunch` を参照。
    if (!acceptsTaskLaunch) return;
    const off = onXaTaskRequest((req) => {
      if (!matchesRequest(req, { studyUid, seriesUid })) return;
      if (!isFreshRequest(req, Date.now())) return;
      // 🚨 **まだ判断できない状態で引き取らない。** レイアウトが解決する前は `isFrameStack` が
      //    false なので、ここで引き取ると「解析できないシリーズ」として捨ててしまう
      //    （実際にこれで実機検証が落ちた）。レイアウトが決まると依存が変わって効果が張り直り、
      //    もう一度 `pullXaTask()` が走るので取りこぼさない。
      if (!layoutReady) return;
      consumeXaTask(req.id);
      if (!isFrameStack) {
        // XA でもフレーム軸が無いシリーズ（単発の静止画など）は解析できない。
        // 引き取った上で**黙って何も起きない状態にしない**。
        emitToast(t("xa.task.reason.noFrames"));
        return;
      }
      if (req.target === "qlv") setQlvDialogOpen(true);
      else if (req.target === "timi") setTimiDialogOpen(true);
    });
    // ビューアのウィンドウは依頼より後に立ち上がる。保留分を取りに行く。
    pullXaTask();
    return off;
  }, [acceptsTaskLaunch, studyUid, seriesUid, isFrameStack, layoutReady, t]);

  /**
   * 同じシリーズのほかのラン（同位相マスクの供給元の候補）。
   *
   * 🔴 `XaFrameExpander` は **Z 軸＝ラン**なので、別ランは「同じシリーズの別 Z」である
   * （`fw/angio-design.md` §5.2）。別シリーズからの取り込みは未対応——幾何が無いので
   * 同一 FOV / 同一角度であることを確かめる手立てが要る。
   */
  const maskRuns = useMemo<MaskRun[]>(() => {
    if (!isFrameStack || !layout.tStack) return [];
    const out: MaskRun[] = [];
    for (let i = 0; i < layout.nZ; i++) {
      const ids = layout.tStack(i, cc) ?? [];
      if (ids.length > 1) out.push({ index: i, label: `${otherAxisSpec.label} ${i + 1}`, imageIds: ids });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout, cc, isFrameStack, otherAxisSpec.label]);

  const dsaImageIds = useMemo(() => {
    if (!dsaToken) return null;
    return zStack.map((_id, t) => dsaImageId(dsaToken, t, dsaVersion));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dsaToken, dsaVersion, zStackKey]);
  const rawDisplayImageIds = reformat.imageIds ?? dsaImageIds ?? thickImageIds ?? zStack;

  // ── XA シネ: dataSet を先に温めてから表示する（fw/angio-design.md §5.5）──────────────
  // 🚨 プリウォームは必須。dicom-image-loader は「dataSet 未キャッシュの初回だけ 1 origin の
  //    フレーム番号を渡す」ため、温めずに描くと最初の 1 枚だけ 1 フレームずれた画像が
  //    Cornerstone の画像キャッシュに載ってしまう（詳細は prewarmXaDataset の JSDoc）。
  const [xaCineSource, setXaCineSource] = useState<XaCineSource | null>(null);
  /** プリウォームが決着した（成功・失敗どちらでも）スタック。表示のゲートに使う。 */
  const [xaPrewarmedKey, setXaPrewarmedKey] = useState<string | null>(null);
  const isFrameStackRef = useRef(isFrameStack);
  isFrameStackRef.current = isFrameStack;
  // Enhanced 多フレーム（loaderFrames）も同じ `&frame=` 経路なので、同じ温めが要る。
  const prewarmNeeded = isFrameStack || layout.loaderFrames === true;
  useEffect(() => {
    if (!prewarmNeeded) {
      setXaCineSource(null);
      return;
    }
    const first = zStack[0];
    if (!first) return;
    // XA は 1 インスタンスに全フレームがある。Enhanced のスタックは複数ファイルにまたがり得るので、
    // 取得元（dataSet キャッシュのキー）ごとに 1 回ずつ温める。ブランク（frame= を持たない）は除く。
    const sources = isFrameStack
      ? [first]
      : [...new Map(zStack.filter((id) => id.includes("frame=")).map((id) => [xaSourceUrlOf(id), id])).values()];
    let cancelled = false;
    Promise.all(sources.map((id) => prewarmXaDataset(id)))
      .then(() => {
        if (!cancelled) setXaCineSource(isFrameStack ? readXaCineSource(first) : null);
      })
      .catch(() => {
        // 取得できなくても既定 fps で再生はできる（描画は通常の imageLoader が再試行する）。
        if (!cancelled) setXaCineSource(null);
      })
      .finally(() => {
        // 失敗しても解除する。ここで止め続けると「何も映らない」ほうの事故になる。
        if (!cancelled) setXaPrewarmedKey(zStackKey);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prewarmNeeded, isFrameStack, zStackKey]);

  /**
   * プリウォームが終わるまでフレームを渡さない。
   *
   * <p>🚨 プリウォームを**始める**だけでは足りない。`Viewer2D` は同じマウントで即座に
   * 1 枚目を読みに行くので、dataSet の取得と競走になる。画像ロードが先に立つと
   * 1 origin の枝を通り、**1 枚目だけ「次のフレーム」の画素**が Cornerstone の画像
   * キャッシュに載る。しかも表示は正しく見える（隣接フレームは似ているため）。
   *
   * <p>実データ（Rubo）では毎回プリウォームが競走に勝っていたので気づけず、
   * **フレームごとに中身が違う GNBP-XA ファントム**で初めて露見した
   * （1 フレーム目の QCA が 2 フレーム目の値を返した）。`isXaDatasetReady` は
   * このために用意してあったのに、どこからも呼ばれていなかった。
   */
  const xaReady = !prewarmNeeded || xaPrewarmedKey === zStackKey;
  const displayImageIds = xaReady ? rawDisplayImageIds : EMPTY_IMAGE_IDS;

  // シリーズ/ランが変わったら DSA は解除する（別ランのマスクを引きずらない）。
  useEffect(() => {
    setDsaOn(false);
    setPendingPresentation(null);
  }, [seriesUid, otherIdx]);

  useEffect(() => {
    if (!dsaOn || !isFrameStack || zStack.length < 2) {
      setDsaToken((prev) => {
        if (prev) releaseDsaSession(prev);
        return null;
      });
      setDsaState(null);
      setDsaResidual(null);
      return;
    }
    let cancelled = false;
    setDsaBusy(true);
    const tags = readXaDsaTags(zStack[0]);
    prepareDsaSession({
      frameIds: zStack,
      maskFrames: tags?.maskFrames ?? null,
      pixelIntensityRelationship: tags?.pixelIntensityRelationship ?? null,
      dx: tags?.dx ?? 0,
      dy: tags?.dy ?? 0,
    })
      .then((token) => {
        if (cancelled) {
          if (token) releaseDsaSession(token);
          return;
        }
        if (!token) {
          emitToast(t("dsa.failed"));
          setDsaOn(false);
          setPendingPresentation(null);
          return;
        }
        setDsaToken(token);
        setDsaState(dsaSessionState(token));
        // 残差は最初から出す（シフトを触るまで数値が出ないと「効いているか」が判断できない）。
        measureDsaResidual(token, zc)
          .then((r) => setDsaResidual(r))
          .catch(() => setDsaResidual(null));

        // ── 自動同位相 DSA（§6.8）──────────────────────────────────
        // 🔴 **await しない。** ここで待つと DSA の表示そのものが数秒遅れる。
        //    差分は先に出し、計画は整い次第あとから当てる。
        setAutoPhase({ status: "running", progress: { step: "read" } });
        void buildAutoPhaseMaskPlan({
          frameIds: zStack,
          frameStartTimesMs: frameStartTimesMs(xaCineSource ?? { numberOfFrames: zStack.length }),
          logarithmic: needsLogTransform(tags?.pixelIntensityRelationship ?? null),
          isCancelled: () => cancelled,
          onProgress: (progress) => {
            if (!cancelled) setAutoPhase({ status: "running", progress });
          },
          // 🔴 **計画の成否に依らず、既定マスクを造影前へ移す**（§5-D）。
          //    既定のままだと露出の立ち上がり（ラン先頭）が落ち先になり、計画に載らない
          //    フレームだけ一様に明るい絵になる——実機で利用者が見た不具合そのもの。
          onPreContrast: ({ preContrast, contrastStart, selfPlan }) => {
            if (cancelled || !preContrast.length) return;
            if (!setDsaMaskFrames(token, preContrast)) return;
            // 🔴 **造影到達を書き戻す（§6.15）。** セッション作成時の onset は
            //    §6.10.2 の絞り込みを通っていない（タグでマスクが与えられていれば null のまま）。
            //    ここで入れないと、診断ダイアログが「造影到達が決まっていない」と言い続け、
            //    同位相マスクを作るボタンが押せない——実機で踏んだ。
            setDsaOnset(token, contrastStart);
            // 🔴 露出の立ち上がりは計画の有無と関係なく存在する。ここで効かせないと
            //    先頭の数フレームだけ一様に明るい絵のまま残る（§5-F）。
            setDsaLevelMatch(token, true, "auto");
            // 🔴 **造影前フレームは自分自身を引く。** 誤差ゼロで、追尾の成否に依らない。
            //    追尾を待たせないよう、ここで先に入れてしまう（§6.10 3-B）。
            if (selfPlan) setDsaFramePlan(token, selfPlan, t("dsa.autoPhase.selfOnly"));
            void rebuildDsaMask(token).then((ok) => {
              if (ok && !cancelled) refreshDsa(token, zc);
            });
          },
        })
          .then((result) => {
            if (cancelled) return;
            setAutoPhase({ status: "done", result });
            // 🔴 **`ok` に依らず計画を入れる。** 失敗しても「造影前は自分自身」の分は正しく、
            //    それを捨てると 1〜8 が他人のマスクに戻る（§6.10 3-B）。
            if (!result.plan) return;
            const label = result.ok ? t("dsa.autoPhase.label") : t("dsa.autoPhase.selfOnly");
            if (setDsaFramePlan(token, result.plan, label)) refreshDsa(token, zc);
          })
          .catch(() => {
            if (!cancelled) setAutoPhase({ status: "done", result: { ok: false, reason: "trackFailed" } });
          });
      })
      .catch(() => {
        if (!cancelled) {
          emitToast(t("dsa.failed"));
          setDsaOn(false);
        }
      })
      .finally(() => {
        if (!cancelled) setDsaBusy(false);
      });
    return () => {
      cancelled = true;
      setAutoPhase(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dsaOn, isFrameStack, zStackKey]);

  // シリーズを離れたら Worker を畳む（画素を掴んだままにしない）。
  useEffect(() => () => releaseAutoPhaseWorker(), []);

  /**
   * 表示中のフレーム列を PNG にして ZIP で保存する（fw/angio-design.md §14.3）。
   * DSA 表示中は差分画像がそのまま出る（displayImageIds を読むため）。
   */
  /**
   * 書き出しに焼く表示条件。**画面と同じ W/L・反転**を全フレームに当てる。
   *
   * 🚨 null を渡す（＝フレームごとに自動 W/L）と**画面と違う絵**になり、しかも
   * フレームごとに窓が変わるので**ちらつく**。DSA のマスク区間のような一様なフレームでは
   * ノイズが全幅に引き伸ばされ、実機で「マスク区間なのに砂嵐」になった（2026-08-23）。
   */
  const exportWindow = (): XaExportWindow | null => {
    // 🚨 **表示中の imageId が一致するビューポートから読む。**
    //    リンク用ツールグループの先頭（`firstLinkedViewport`）から読むと、レイアウトや
    //    登録の状況で**取れないことがある**——実機ではそれで null になり、
    //    フレームごとの自動 W/L に落ちていた（MP4 の先頭フレームが中間調へ寄る形で発覚）。
    const target = displayImageIds[zc];
    if (!target) return null;
    const engine = getRenderingEngine(ENGINE_ID);
    for (const vp of engine?.getViewports() ?? []) {
      const current = (vp as { getCurrentImageId?: () => string | undefined }).getCurrentImageId?.();
      if (current !== target) continue;
      const w = readVoiWindow(vp);
      if (!w) continue;
      const invert = !!(vp.getProperties?.() as { invert?: boolean } | undefined)?.invert;
      // 🔴 **DSA の合成画像は、素直な「lower→0 / upper→255」の逆で描かれている**
      //    （2026-08-23 に実機で測定）。ネイティブフレームは式どおりなので、合成のときだけ反転する。
      //
      //    実測: 合成フレーム 0 は画素平均 0.0000272・VOI [−0.1608, +0.2878] なので式では 91.4 だが、
      //    画面（canvas の画像矩形）は 163.5 ＝ 255 − 91.4。ネイティブは式 180.6 に対し画面 180.4 で一致。
      //    見た目は「血管が暗い＝古典的な DSA」になっており、利用者の期待には合っている。
      //    ⚠️ ただし**そうなっている理由は Cornerstone 側にあり、こちらの意図ではない**
      //      （合成画像に photometricInterpretation を載せていないのが疑わしい。§6.6 に記録）。
      //      表示の極性を変えるのは利用者に見える変更なので、ここでは**書き出しを画面に合わせる**。
      //      画面と書き出しがずれたら `automator/src/spike/xaMp4Check.ts` が落とす。
      const composite = target.startsWith("graphy-dsa:");
      // SIGMOID・VOI LUT も画面と同じに焼く。SIGMOID の範囲は窓との約束が違う（幅・中心がずれる）。
      const tone = commandKey ? queryViewerCommand(commandKey, (c) => c.getToneRender()) : null;
      const sigmoid = tone?.kind === "sigmoid";
      return {
        windowCenter: w.center + (sigmoid ? 0.5 : 0),
        windowWidth: w.width + (sigmoid ? 1 : 0),
        invert: composite ? !invert : invert,
        tone,
      };
    }
    return null;
  };

  /**
   * 書き出しに使う fps。
   *
   * 🔴 **XA は `viewer.cineFps`（環境設定の既定 10）ではなく、DICOM タグ由来の再生速度**
   * （`resolveXaFps`）で再生している。前者で書き出すと**画面と尺が変わる**——
   * 実機で 15fps 相当のシネが 10fps の MP4 になっていた（2026-08-23）。
   */
  const exportFps = (): number => (xaCineSource ? resolveXaFps(xaCineSource).fps : fps);

  /**
   * 表示中のシネを MP4 で書き出す（§14.3）。
   *
   * 🚨 **PNG 書き出しと同じ絵**を送る（DSA の差分・W/L・反転を当てた後）。元の DICOM から
   * 作り直すと画面と違う動画になる。エンコードは backend の ffmpeg（取込側と同じ約束）。
   * 🔴 **再生速度は画面と同じ fps** で書く。既定値で書くと、可変レート DSA で尺が変わる。
   */
  const exportMp4 = () => {
    if (!window.confirm(t("xa.export.burnedInWarning"))) return;
    setExportBusy(true);
    setExportDone(0);
    const ids = [...displayImageIds];
    exportFramesAsZip(ids, exportWindow(), "f", (done) => setExportDone(done))
      .then((zip) => {
        if (!zip) throw new Error("no frames");
        return encodeFramesMp4(zip, exportFps());
      })
      .then((mp4) => downloadBytes(mp4, `${seriesLabel || "xa"}.mp4`, "video/mp4"))
      .catch((e: unknown) => {
        // ffmpeg が無い環境は「壊れた」ではなく「足りない」。文言を分ける。
        const status = (e as { status?: number } | null)?.status;
        emitToast(status === 422 ? t("xa.export.mp4.needsFfmpeg") : t("xa.export.failed"));
      })
      .finally(() => setExportBusy(false));
  };

  const exportFrames = () => {
    if (!window.confirm(t("xa.export.burnedInWarning"))) return;
    setExportBusy(true);
    setExportDone(0);
    const ids = [...displayImageIds];
    exportFramesAsZip(ids, exportWindow(), `${seriesLabel || "xa"}-frame`, (done) => setExportDone(done))
      .then((zip) => {
        if (!zip) {
          emitToast(t("xa.export.failed"));
          return;
        }
        downloadBytes(zip, `${seriesLabel || "xa"}-frames.zip`, "application/zip");
      })
      .catch(() => emitToast(t("xa.export.failed")))
      .finally(() => setExportBusy(false));
  };

  /**
   * フレームを送ったら背景残差も測り直す。
   *
   * <p>🚨 **これが無いと、別のフレームの残差が出たまま**になる（GNBP-XA-2 の実機検証で発覚）。
   * 体動 (3, −2) のフレームへ送っても数値が動かず、**ずれているのに「合っている」**ように
   * 見えていた。目視でなく数値で判断させるための表示なので、古い値が残るのは致命的。
   *
   * <p>シネ再生中に毎フレーム測ると重い（512² の差分＋全画素ソート）ので、送るのが
   * 落ち着いてから測る。
   */
  useEffect(() => {
    if (!dsaToken) return;
    // 🔴 **状態はフレームを変えたらすぐ読み直す**（§6.8）。同位相マスクが効いていると
    //    マスクもシフトもフレームごとに違うので、これを忘れると**画面が古いフレームの
    //    マスクを表示したまま**になる。実際 Phase 2 でそれを取りこぼし、
    //    「フレームを送ってもマスクが変わらない」＝効いていないように見えていた。
    //    残差と違って読み直しは安い（画素を触らない）ので、デバウンスしない。
    setDsaState(dsaSessionState(dsaToken, zc));
    const id = window.setTimeout(() => {
      measureDsaResidual(dsaToken, zc)
        .then((r) => setDsaResidual(r))
        .catch(() => setDsaResidual(null));
    }, 300);
    return () => window.clearTimeout(id);
  }, [dsaToken, zc, dsaVersion]);

  // keydown ハンドラは要素へ 1 度だけ張るので、そこから見る最新値は ref で持つ。
  // （依存に入れて張り直すと、リスナの付け外しが毎レンダ走って打鍵を取りこぼす。）
  const dsaTokenRef = useRef<string | null>(null);
  dsaTokenRef.current = dsaToken;
  const dsaScopeRef = useRef<DsaShiftScope>("all");
  dsaScopeRef.current = dsaScope;
  // （`zcRef` は下の sync 用リーフを共用する。）

  /** DSA のパラメータを変えた後に呼ぶ（再合成 → 状態と残差の更新）。 */
  const refreshDsa = (token: string, frame: number) => {
    setDsaVersion((v) => v + 1);
    // 🔴 フレームを渡す。同位相マスクが効いていると、マスクもシフトもフレームごとに違う。
    setDsaState(dsaSessionState(token, frame));
    measureDsaResidual(token, frame)
      .then((r) => setDsaResidual(r))
      .catch(() => setDsaResidual(null));
  };
  const refreshDsaRef = useRef(refreshDsa);
  refreshDsaRef.current = refreshDsa;

  /**
   * 読み込んだ表示状態（GSPS）を当てる（§14.1）。
   *
   * 🚨 **当てられるものだけを当てる。** 何が当たり何が当たらなかったかは
   * {@link XaPresentationDialog} が一覧に出す（ここで握りつぶさない）。
   */
  const applyPresentation = (plan: PresentationPlan) => {
    const display: PresentationDisplay = { voi: plan.voi, invert: plan.invert, rotation: plan.rotation, flipHorizontal: plan.flipHorizontal };
    if (plan.mmPerPx != null) {
      // 出自は "gsps"。人が測った校正と混ぜない（表示にもそう出る）。保存まで含めて確定する。
      void persistXaUserCalibration(seriesUid, { mmPerPx: plan.mmPerPx, method: "gsps" }).then(() =>
        setCalibVersion((v) => v + 1),
      );
      setCalibVersion((v) => v + 1);
    }
    if (plan.dsa && isFrameStack && zStack.length >= 2) {
      // DSA は 1 枚表示にだけ出る。窓は差分の値で書かれているので、DSA の表示ができてから当てる（下の effect）。
      setGridCols(0);
      setPendingPresentation({ dsa: plan.dsa, display });
      setDsaOn(true);
    } else {
      applyPresentationToTiles(syncGroupId, display);
    }
  };

  // 保留していた指定を当てる。子（Viewer2D）の effect が先に走るので、差し替え中のタイルは指定を預かって読み込み後に当てる。
  useEffect(() => {
    if (!pendingPresentation || gridOn) return;
    const { dsa, display } = pendingPresentation;
    if (!dsa) {
      setPendingPresentation(null);
      applyPresentationToTiles(syncGroupId, display);
      return;
    }
    if (!dsaToken) return;
    setPendingPresentation(null);
    setDsaMaskFrames(dsaToken, dsa.maskFrameIndices);
    setDsaShift(dsaToken, dsa.dx, dsa.dy);
    rebuildDsaMask(dsaToken)
      .then(() => {
        refreshDsa(dsaToken, zc);
        // 合成し直した画像への差し替えと同じ回で当てる。
        setPendingPresentation({ dsa: null, display });
      })
      .catch(() => emitToast(t("dsa.failed")));
    // zc（表示フレーム）は残差の測り直しにだけ使う。依存に入れると当て直しが走る。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingPresentation, dsaToken, gridOn]);

  // スタックの差し替え回数を数える（XA でフレーム送りのたびに増えるなら stackAxis の配線ミス）。
  const stackKeyForCount = displayImageIds[0] ?? "";
  useEffect(() => {
    if (stackKeyForCount) countStackSwap();
  }, [stackKeyForCount, displayImageIds.length]);

  // ThickSlab の ON/OFF・厚み変更で送りの母数（ドメイン）が変わる。同じ物理スライスを保つよう
  // 直前ドメインの位置 → ネイティブ連続 Z → 新ドメインへ変換する（モード切替時のみ）。
  const prevThickRef = useRef<{ on: boolean; sps: number }>({ on: false, sps: 1 });
  useEffect(() => {
    const prev = prevThickRef.current;
    if (prev.on === effectiveThick && prev.sps === slicesPerStep) return;
    setZ((cur) => {
      const nativePos = prev.on ? digitalToFractionalOriginalZ(cur, prev.sps, nZ) : cur;
      const next = effectiveThick
        ? originalToDigitalZ(nativePos, slicesPerStep, digitalCount)
        : Math.round(Math.min(Math.max(0, nativePos), nZ - 1));
      return Math.min(Math.max(0, next), (effectiveThick ? digitalCount : nZ) - 1);
    });
    prevThickRef.current = { on: effectiveThick, sps: slicesPerStep };
  }, [effectiveThick, slicesPerStep, nZ, digitalCount]);

  // ── Z 並べ替え（Image メニュー → seriesCommands）────────────────
  // 動画 IOD はブロック。IPP 並べ替えは幾何が無いシリーズでは不可。並べ替え後は
  // 表示中の画像（imageId）を追従させて同じスライスを保つ。
  const currentImageId = zStack[nativeZ];
  const hasVideoRef = useRef(hasVideo); hasVideoRef.current = hasVideo;
  const thickAvailableRef = useRef(thickUiAvailable); thickAvailableRef.current = thickUiAvailable;
  const gappedConcatRef = useRef(gappedConcat); gappedConcatRef.current = gappedConcat;
  const sortMetaRef = useRef<SortMeta | null>(sortMeta); sortMetaRef.current = sortMeta;
  const currentImageIdRef = useRef(currentImageId); currentImageIdRef.current = currentImageId;
  const pendingFollowRef = useRef<string | null>(null);

  // 並べ替えで Z 配列が変わった後、直前に見ていた画像の新しい位置へ Z を合わせる。
  useEffect(() => {
    const id = pendingFollowRef.current;
    if (id == null) return;
    pendingFollowRef.current = null;
    const idx = layout.zStack(cc, tc).indexOf(id);
    // ThickSlab ON 時は送りがデジタルドメインのため、ネイティブ位置 idx をデジタル Z に変換する。
    if (idx >= 0) setZ(effectiveThick ? originalToDigitalZ(idx, slicesPerStep, digitalCount) : idx);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout, cc, tc]);

  // 画面メニュー/ツールバーからの並べ替えコマンドを受ける（キー = tileId）。
  useEffect(() => {
    if (!commandKey) return;
    return registerSeriesCommands(commandKey, {
      // 表示位置の移動（プラグイン・結果パネルからの「そのスライスへ飛ぶ」）。
      // 範囲外は端に丸める（黙って別の場所へ飛ばさない）。
      goTo: ({ z: nz, c: nc, t: nt }) => {
        if (typeof nz === "number" && Number.isFinite(nz)) {
          setZ(() => Math.max(0, Math.min(Math.max(0, activeCountRef.current - 1), Math.round(nz))));
        }
        if (typeof nc === "number" && Number.isFinite(nc)) {
          setC(() => Math.max(0, Math.min(Math.max(0, layoutRef.current.nC - 1), Math.round(nc))));
        }
        if (typeof nt === "number" && Number.isFinite(nt)) {
          setTIdx(() => Math.max(0, Math.min(Math.max(0, layoutRef.current.nT - 1), Math.round(nt))));
        }
      },
      setSortMode: (mode) => {
        if (hasVideoRef.current) {
          emitToast(t("viewer2d.sort.videoBlocked"));
          return;
        }
        const meta = sortMetaRef.current;
        if (isIppMode(mode)) {
          if (!meta?.hasSpatial) {
            emitToast(t("viewer2d.sort.noIpp"));
            return;
          }
        } else if (!meta?.hasInstance) {
          emitToast(t("viewer2d.sort.noInstance"));
          return;
        }
        pendingFollowRef.current = currentImageIdRef.current ?? null;
        setSortMode(mode);
      },
      // View メニュー「Slab MIP」→ ThickSlab の投影方式＋既定厚で ON / OFF。
      setSlab: (projection) => {
        if (projection === null) {
          setThickSlabOn(false);
          return;
        }
        if (!thickAvailableRef.current) {
          emitToast(t(gappedConcatRef.current ? "series.thickSlab.concatGap" : "series.thickSlab.unavailable"));
          return;
        }
        setThickSlabProj(projection);
        setThickSlabMm(defaultSlabThickness(projection));
        setThickSlabOn(true);
      },
      setOrientation: (o, opts) => requestOrientation(o, opts?.interactive !== false),
      setNavigator: (open, nc) => {
        const av = navigatorAvailability(layoutRef.current, hasVideoRef.current);
        if (!av.ok) return av.reason;
        if (open) {
          if (typeof nc === "number" && Number.isFinite(nc)) {
            setC(Math.max(0, Math.min(Math.max(0, layoutRef.current.nC - 1), Math.round(nc))));
          }
          setGridCols(0);
        }
        setNavOpen(open);
        return "ok";
      },
      getNavigator: () => {
        const lay = layoutRef.current;
        const av = navigatorAvailability(lay, hasVideoRef.current);
        const cur = Math.max(0, Math.min(Math.max(0, lay.nC - 1), cRef.current));
        return {
          available: av.ok,
          reason: av.ok ? undefined : av.reason,
          open: navOpenRef.current && av.ok,
          nT: lay.nT,
          nZ: lay.nZ,
          nC: lay.nC,
          c: cur,
          missing: av.ok ? missingCells(lay, cur) : [],
          labels: lay.tLabels,
        };
      },
      getMovieSource: () => {
        const m = movieRef.current;
        const blocked = m.hasVideo ? "video" : m.isFrameStack ? "frame-stack" : null;
        // 欠けた位置（ブランク）はコマにしない。ThickSlab・断面切替の表示中は、表示用の並びをそのまま使う。
        const ids = m.realList ? m.realList.map((zi) => m.displayImageIds[zi]) : [...m.displayImageIds];
        const index = m.realList ? Math.max(0, m.realList.indexOf(m.zc)) : m.zc;
        const ph = blocked ? null : moviePhaseIds(layoutRef.current, cRef.current, m.nativeZ, m.tc);
        const phase = ph ? { ...ph, blocked: m.synthetic ? "synthetic" as const : layoutRef.current.nT < 2 ? "one-phase" as const : null } : null;
        return { ids, index, excluded: m.realList ? m.displayImageIds.length - m.realList.length : 0, fps: m.fps, synthetic: m.synthetic, blocked, phase };
      },
      currentKeyRef: () => {
        const k = keyNavRef.current;
        if (k.hasVideo || k.reformatOn || k.effectiveThick) return null;
        const id = k.zStack[k.nativeZ];
        const sop = id ? sopFromImageId(id) : null;
        if (!id || !sop) return null;
        const inst = k.instances.find((i) => i.sopInstanceUid === sop);
        return {
          sopInstanceUid: sop,
          seriesInstanceUid: k.seriesUid,
          frame0: frameOfImageId(id),
          instanceNumber: inst?.instanceNumber ?? null,
          label: t("report.keyImages.instance", { number: inst?.instanceNumber ?? "?" }),
        };
      },
      goToKeyImage: (dir) => {
        const k = keyNavRef.current;
        if (k.hasVideo || k.reformatOn || k.effectiveThick) return "unavailable";
        const idx = keyIndices(getCachedKeyImages(k.studyUid), k.zStack, (id) => {
          const sop = sopFromImageId(id);
          return sop ? { sop, frame0: frameOfImageId(id) } : null;
        });
        if (idx.length === 0) return "none";
        const to = neighborIndex(idx, k.nativeZ, dir);
        if (to === null) return "end";
        setZ(to);
        return "moved";
      },
      getOrientationState: () => {
        const av = reformatAvailRef.current;
        const st = reformatStateRef.current;
        return {
          orientation: st.orientation,
          loading: st.loading,
          available: av.ok,
          reason: av.ok ? undefined : av.reason,
          sliceCount: st.count,
          labelScheme: orientationSchemeRef.current,
        };
      },
    });
  }, [commandKey, t]);

  // 無効条件になったら Slider に戻し 1 枚目へ。
  useEffect(() => {
    if (gridDisabled && gridCols !== 0) {
      setGridCols(0);
      setZ(0);
    }
  }, [gridDisabled, gridCols]);

  useEffect(() => {
    if (navOpen && !navAvail.ok) setNavOpen(false);
  }, [navOpen, navAvail.ok]);

  const switchMode = (cols: number) => {
    // 100 枚超で Grid に切替える場合は確認。キャンセルなら SliderView のまま変更しない。
    if (cols > 0 && nZ > GRID_WARN_THRESHOLD) {
      if (!window.confirm(t("series.grid.warnMany", { n: nZ }))) {
        return;
      }
    }
    if (cols > 0) setNavOpen(false);
    setGridCols(cols);
    if (cols === 0) {
      setZ(0); // Slider に戻ったら 1 枚目を表示
    }
  };

  // GridView リンク用の同期グループ ID（このシリーズビューア内で一意）。
  const rawId = useId();
  const syncGroupId = useMemo(() => `graphy-grid-${rawId.replace(/[^a-zA-Z0-9]/g, "")}`, [rawId]);

  // 先頭ビューポートに変換を適用 → camera/VOI 同期で全セルへ波及（シリーズ全体リンク）。
  const firstLinkedViewport = (): Types.IStackViewport | undefined => {
    const ids = ToolGroupManager.getToolGroup(syncGroupId)?.getViewportIds() ?? [];
    const engine = getRenderingEngine(ENGINE_ID);
    for (const id of ids) {
      const vp = engine?.getViewport(id) as Types.IStackViewport | undefined;
      if (vp) return vp;
    }
    return undefined;
  };
  const linkApply = (patch: Parameters<typeof applyTransform>[1]) => {
    const vp = firstLinkedViewport();
    if (vp) applyTransform(vp, patch);
  };
  const gRotate = () => {
    const vp = firstLinkedViewport();
    if (vp) applyTransform(vp, { rotation: (readTransform(vp).rotation + 90) % 360 });
  };
  const gFlipH = () => {
    const vp = firstLinkedViewport();
    if (vp) applyTransform(vp, { flipHorizontal: !readTransform(vp).flipHorizontal });
  };
  const gFlipV = () => {
    const vp = firstLinkedViewport();
    if (vp) applyTransform(vp, { flipVertical: !readTransform(vp).flipVertical });
  };
  const gZoom = (f: number) => {
    const vp = firstLinkedViewport();
    if (vp) applyTransform(vp, { zoom: readTransform(vp).zoom * f });
  };

  // シネ再生（各次元を独立してループ送り）。
  const cineInterval = Math.max(16, Math.round(1000 / fps));
  useEffect(() => {
    if (!playZ || activeCount <= 1 || navLocked) return;
    const id = window.setInterval(
      () => setZ((p) => (realList ? nextRealLoop(realList, p) : (p + 1) % activeCount)),
      cineInterval,
    );
    return () => window.clearInterval(id);
  }, [playZ, cineInterval, activeCount, navLocked, realList]);
  useEffect(() => {
    if (!playC || layout.nC <= 1) return;
    const id = window.setInterval(() => setC((p) => (p + 1) % layout.nC), cineInterval);
    return () => window.clearInterval(id);
  }, [playC, cineInterval, layout.nC]);
  useEffect(() => {
    // tIdx は「スタック以外のもう 1 本」の状態（frame-stack ではラン軸）。母数は otherCount。
    if (!playT || otherCount <= 1) return;
    const id = window.setInterval(() => setTIdx((p) => (p + 1) % otherCount), cineInterval);
    return () => window.clearInterval(id);
  }, [playT, cineInterval, otherCount]);

  // キー操作（↑/→ で次、↓/← で前スライス）とホイール送り。Grid 中は無効（グリッドをスクロール）。
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = rootRef.current;
    if (!el || stackHidden) return;
    // 🔴 解析中（QCA 等）はフレームを動かさない（`sliceNavigationLock.ts`）。
    //    裏で送られると、画面の画像とダイアログの数値が別フレームのものになり、
    //    しかも**エラーが出ない**——気付けない食い違いになる。
    //    ホイール・キー・3 本指ドラッグの入口をここ 1 本に絞ってある。
    const step = (d: number) => {
      if (isSliceNavigationLocked()) return;
      setZ((p) => (realList ? stepReal(realList, p, d) : Math.max(0, Math.min(activeCount - 1, p + d))));
    };
    const jumpTo = (z: number) => {
      if (isSliceNavigationLocked()) return;
      setZ(realList ? (z <= 0 ? realList[0] : realList[realList.length - 1]) : z);
    };
    // 既定ショートカット（registry）に従う。ArrowUp=前, ArrowDown=次, Home/End=先頭/末尾,
    // Space=シネ, O=テキストオーバーレイ切替。
    const onKey = (e: KeyboardEvent) => {
      // コントロール（スライダー/ボタン/セレクト）操作中は誤爆させない。
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || tag === "BUTTON") return;
      // 器（解析ダイアログ等）の中のキーもビューアのものではない（ホイールと同じ理由）。
      if (isInsideViewerOverlay(e.target)) return;
      // ↑↓ に加えてテンキー 8/2 も受ける（NumLock 非依存・1 打鍵 = 1 スライス）。
      if (matchesShortcut("nav-prev-slice", e)) {
        step(-1);
        e.preventDefault();
      } else if (matchesShortcut("nav-next-slice", e)) {
        step(1);
        e.preventDefault();
      } else if (matchesCombo("Home", e)) {
        jumpTo(0);
        e.preventDefault();
      } else if (matchesCombo("End", e)) {
        jumpTo(activeCount - 1);
        e.preventDefault();
      } else if (matchesCombo("Space", e)) {
        // 解析中はシネも始めない（始まればフレームが動く＝同じ事故）。
        if (!isSliceNavigationLocked()) setPlayZ((p) => !p);
        e.preventDefault();
      } else if (matchesCombo("O", e)) {
        setOverlays((o) => ({ ...o, text: !o.text }));
        e.preventDefault();
      } else if (e.altKey && dsaTokenRef.current && DSA_ARROWS[e.key]) {
        // DSA のピクセルシフト（§6.4 の「矢印キー 1px / Shift+矢印 0.1px」）。
        // 🔴 **素の矢印はスライス送りのまま**なので Alt を付ける（`shortcuts/registry.ts` の注記）。
        //    DSA 表示中でなければ何も起きない——同じキーが文脈で別の事をするのは避ける。
        const [ux, uy] = DSA_ARROWS[e.key];
        const stepPx = e.shiftKey ? 0.1 : 1;
        nudgeDsaShift(dsaTokenRef.current, ux * stepPx, uy * stepPx, dsaScopeRef.current, zcRef.current);
        refreshDsaRef.current(dsaTokenRef.current, zcRef.current);
        e.preventDefault();
      }
    };
    // 🔴 ホイールは **1 ノッチ = 1 スライス**（`wheelScroll.ts`）。
    // 以前は wheel イベントごとに step(±1) しており、高分解能ホイールとトラックパッドが
    // 1 回の操作で何十件もイベントを出すため、少し回しただけで一気に飛んでいた。
    const wheelStep = createWheelStepper();
    const onWheel = (e: WheelEvent) => {
      // 🔴 **器（解析ダイアログ等）の中で回したホイールはビューアのものではない**
      //    （実機で言われた・2026-09-01。`viewerOverlay.ts`）。器は根の子として描かれるので
      //    イベントがここまで上がってくる。ここで `preventDefault` すると器自身の縦スクロールが
      //    死に、**代わりに裏のフレームが送られる**。錠では直らない（錠はフレーム送りだけを
      //    止めるので、スクロールは `preventDefault` に殺されたまま）。
      if (isInsideViewerOverlay(e.target)) return;
      e.preventDefault();
      const d = wheelStep(e.deltaY, e.deltaMode, e.timeStamp);
      if (d !== 0) step(d);
    };

    // ── 3 本指の縦ドラッグでスライス送り（タッチ端末。fw/mobile-ui-design.md §3.3） ──
    // ⚠️ Cornerstone の StackScrollTool は使わない。表示スライスは**この React state（z）が唯一の
    // 出所**で、ツールが viewport の imageIdIndex を直接動かすと次の再描画で巻き戻る。
    // 1 本指＝アクティブツール、2 本指＝ピンチ Zoom+Pan は Cornerstone 側（Viewer2D のバインド）。
    let scrollAnchorY: number | null = null;
    const onTouchStart = (e: TouchEvent) => {
      // 器の中の 3 本指も同じ（器をなぞってスクロールしたいのであって、フレーム送りではない）。
      scrollAnchorY =
        e.touches.length === 3 && !isInsideViewerOverlay(e.target) ? e.touches[0].clientY : null;
    };
    const onTouchMove = (e: TouchEvent) => {
      if (scrollAnchorY === null || e.touches.length !== 3) return;
      e.preventDefault(); // ページスクロールに奪われないようにする
      const steps = sliceStepsFromDrag(e.touches[0].clientY - scrollAnchorY);
      if (steps === 0) return;
      step(steps); // 下へなぞる = 次のスライス（ホイールと同じ向き）
      scrollAnchorY = advanceAnchor(scrollAnchorY, steps);
    };
    const onTouchEnd = () => {
      scrollAnchorY = null;
    };

    el.addEventListener("keydown", onKey);
    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("touchstart", onTouchStart, { passive: true });
    el.addEventListener("touchmove", onTouchMove, { passive: false });
    el.addEventListener("touchend", onTouchEnd, { passive: true });
    el.addEventListener("touchcancel", onTouchEnd, { passive: true });
    return () => {
      el.removeEventListener("keydown", onKey);
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("touchend", onTouchEnd);
      el.removeEventListener("touchcancel", onTouchEnd);
    };
  }, [activeCount, stackHidden, realList]);

  // T/C を切り替えて、今の Z がその (c, t) では欠けている（ブランク位置）ときは、物理位置が最も近い実画像へ寄せる。
  useEffect(() => {
    if (!realList) return;
    setZ((p) => (realList.includes(p) ? p : nearestReal(realList, p, layout.ippAt, layout.normal)));
  }, [realList, layout]);

  // ── シリーズ Sync ─────────────────────────────────────────
  //
  // SliderView かつ Sync ON のとき、グローバル coordinator（sliceSync）に参加する。
  // ユーザー操作でスライスが動いたら publishSlice し、他タイルへ座標/単純同期で伝播する。
  // coordinator からの移動（applyIndex）は syncDrivenRef で再 publish を抑止（ループ防止）。

  const syncDrivenRef = useRef(false);
  const sliceSyncId = useMemo(() => `slicesync-${rawId.replace(/[^a-zA-Z0-9]/g, "")}`, [rawId]);
  // getState/applyIndex が常に最新値を参照するためのリーフ。
  const zcRef = useRef(zc); zcRef.current = zc;
  const layoutRef = useRef(layout); layoutRef.current = layout;
  const navOpenRef = useRef(navOpen); navOpenRef.current = navOpen;
  const cRef = useRef(cc); cRef.current = cc;
  // ThickSlab のデジタル写像を sync(getState) から最新参照するためのリーフ。
  const activeCountRef = useRef(activeCount); activeCountRef.current = activeCount;
  const nZNativeRef = useRef(nZ); nZNativeRef.current = nZ;
  const effectiveThickRef = useRef(effectiveThick); effectiveThickRef.current = effectiveThick;
  const slicesPerStepRef = useRef(slicesPerStep); slicesPerStepRef.current = slicesPerStep;
  // キー画像の登録・移動が、最新の表示状態を引くためのリーフ。
  const keyNavRef = useRef({ zStack, nativeZ, reformatOn, effectiveThick, hasVideo, instances, studyUid, seriesUid });
  keyNavRef.current = { zStack, nativeZ, reformatOn, effectiveThick, hasVideo, instances, studyUid, seriesUid };
  const movieRef = useRef({ displayImageIds, realList, zc, nativeZ, tc, fps, hasVideo, isFrameStack, synthetic: reformatOn || !!effectiveThick });
  movieRef.current = { displayImageIds, realList, zc, nativeZ, tc, fps, hasVideo, isFrameStack, synthetic: reformatOn || !!effectiveThick };
  // このスタディのキー画像（レポートの下書き）。登録・解除・レポート編集画面での変更を ★ に反映する。
  const [keyList, setKeyList] = useState(() => getCachedKeyImages(studyUid));
  useEffect(() => {
    setKeyList(getCachedKeyImages(studyUid));
    const off = subscribeKeyImages(studyUid, () => setKeyList(getCachedKeyImages(studyUid)));
    void loadKeyImages(studyUid).catch(() => undefined);
    return off;
  }, [studyUid]);
  const markedSop = currentImageId && !hasVideo && !reformatOn && !effectiveThick ? sopFromImageId(currentImageId) : null;
  const keyMarked = !!markedSop && isKey(keyList, markedSop, frameOfImageId(currentImageId!));

  // スタックが空間スライスでない（XA のフレーム軸など）シリーズは同期に参加しない。
  // 投影像には患者座標の断面が無く、他シリーズと突き合わせる意味がないため。
  // 断面の表示中も同期に参加しない（座標同期は原画像の法線方向の位置で突き合わせるため）。
  const syncOn = syncEnabled && !stackHidden && spatialStack && !reformatOn;
  // 3D ポイントは Sync の ON/OFF に関係なく、空間スタックのタイルなら参加する（印は全タイルに出す。スライスを動かすのは Sync ON のみ）。
  const crossPointEligible = !stackHidden && spatialStack && !reformatOn;
  const syncOnRef = useRef(syncOn); syncOnRef.current = syncOn;
  /** 座標同期・3D ポイントが使う、このタイルの現在のスライス状態（ThickSlab はデジタル Z）。 */
  const getSliceSyncState = (): SliceSyncState => {
    const lay = layoutRef.current;
    // ThickSlab ON はデジタル枚数＋各デジタル Z→ネイティブ IPP 写像で座標同期する
    // （他シリーズはテーブル位置 mm で一致判定するため native と整合）。
    if (effectiveThickRef.current) {
      const dc = activeCountRef.current;
      const s = slicesPerStepRef.current;
      const nn = nZNativeRef.current;
      const ipps = Array.from({ length: dc }, (_, dz) => lay.ippAt?.(digitalToNativeZ(dz, s, nn)) ?? null);
      return { index: zcRef.current, nZ: dc, ipps, normal: lay.normal ?? null };
    }
    const n = nZNativeRef.current;
    const ipps = Array.from({ length: n }, (_, z2) => lay.ippAt?.(z2) ?? null);
    return { index: zcRef.current, nZ: n, ipps, normal: lay.normal ?? null };
  };
  const getSliceSyncStateRef = useRef(getSliceSyncState); getSliceSyncStateRef.current = getSliceSyncState;
  useEffect(() => {
    if (!syncOn) return;
    const unregister = registerSliceSync({
      id: sliceSyncId,
      group: patientKey ?? "",
      getState: () => getSliceSyncStateRef.current(),
      applyIndex: (z) => {
        syncDrivenRef.current = true;
        setZ(z);
      },
      series: () => ({ studyUid, seriesUid, forUid: layoutRef.current.frameOfReferenceUid ?? "" }),
    });
    return unregister;
  }, [syncOn, sliceSyncId, patientKey, studyUid, seriesUid]);
  useEffect(() => {
    if (!crossPointEligible) return;
    return registerCrossPointTile({
      id: sliceSyncId,
      group: patientKey ?? "",
      forUid: layoutRef.current.frameOfReferenceUid ?? "",
      getState: () => getSliceSyncStateRef.current(),
      applyIndex: (z) => {
        syncDrivenRef.current = true;
        setZ(z);
      },
      syncOn: () => syncOnRef.current,
      studyUid,
      seriesUid,
    });
    // layout が変わる（別シリーズ）と FoR も変わるので再登録する。
  }, [crossPointEligible, sliceSyncId, patientKey, layout, studyUid, seriesUid]);
  // 表示中のスライスが変わったら、印（面内か・面外の距離）を各タイルで更新する。
  useEffect(() => {
    bumpCrossPoint();
  }, [zc, activeCount]);

  // 別ウィンドウ（ROI 特徴量の画面）からの「見せて」を受けるため、自分のシリーズを登録する。
  useEffect(() => {
    if (!concat) return registerRevealSeries(seriesUid);
    const offs = [...new Set(concat.cells.map((cell) => cell.series))].map((s) => registerRevealSeries(s));
    return () => offs.forEach((off) => off());
  }, [seriesUid, concat]);

  // ── ROI を見せる（ROI マネージャの行選択・複製の直後）─────────────────────
  // 宛先は SOP Instance UID ＋フレーム番号。どのタイルがその画像を持っているかは
  // 発火側には分からないので、**受け手が自分のスタックに在るかを判定**する。
  const otherCountRef = useRef(otherCount); otherCountRef.current = otherCount;
  useEffect(() => {
    return subscribeRoiReveal((req) => {
      // 🔴 解析中（QCA 等）はフレームを動かさない。裏で送られると画面の画像とダイアログの
      //    数値が別フレームのものになり、しかも**エラーが出ない**（`sliceNavigationLock.ts`）。
      if (isSliceNavigationLocked()) return;
      if (req.seriesUid && req.seriesUid !== seriesUid) return;
      const lay = layoutRef.current;
      const frameStack = isFrameStackRef.current;
      const others = Math.max(1, otherCountRef.current);
      for (let ci = 0; ci < Math.max(1, lay.nC); ci++) {
        for (let oi = 0; oi < others; oi++) {
          const stack = frameStack ? (lay.tStack?.(oi, ci) ?? []) : lay.zStack(ci, oi);
          if (!stack.length) continue;
          // 🔴 添字では引かない。XA の 1 ラン数百フレームは同じ SOP を持つので、
          //    imageId 自身の `frame=` と突き合わせる（`roiRestore` の解決規則をそのまま使う）。
          const hit = resolveImageId(sopIndex(stack), req.sopInstanceUid, req.frame ?? undefined);
          const idx = hit ? stack.indexOf(hit) : -1;
          if (idx < 0) continue;
          setC(ci);
          setTIdx(oi);
          // ThickSlab ON のとき z は「デジタルスライス」の index なので換算して渡す。
          setZ(
            effectiveThickRef.current
              ? originalToDigitalZ(idx, slicesPerStepRef.current, activeCountRef.current)
              : idx,
          );
          return;
        }
      }
      // どのスタックにも無い＝このタイルの担当ではない。何もしない（他タイルを動かさない）。
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seriesUid]);

  // スライス変化を coordinator に publish。Sync 受信由来（syncDrivenRef）は再 publish しない。
  useEffect(() => {
    if (syncDrivenRef.current) {
      syncDrivenRef.current = false;
      return;
    }
    if (syncOn) publishSlice(sliceSyncId);
  }, [zc, activeCount, syncOn, sliceSyncId]);

  // 現在表示中の Z/C/T を上位へ通知（Fusion の初期 C/T 引き継ぎ・Histogram の初期 Z/C/T 用）。
  // ThickSlab ON でも下流はネイティブ Z を前提とするため、native 位置で通知する。
  // frame-stack（XA）では役割が入れ替わるので、レイアウト座標系（z=ラン, t=フレーム）へ戻して通知する。
  const dimZ = isFrameStack ? otherIdx : nativeZ;
  const dimT = isFrameStack ? zc : tc;
  useEffect(() => {
    onDimChange?.(cc, dimT, dimZ);
  }, [cc, dimT, dimZ, onDimChange]);

  const toggle = (k: keyof OverlayState) => setOverlays((o) => ({ ...o, [k]: !o[k] }));

  // ROI/Mask 作成時の紐付けコンテキスト（z は Viewer2D 側で現在 index を補う）。
  const roiContext = useMemo(
    () => ({
      patientKey: patientKey ?? "", studyUid, seriesUid, seriesLabel: seriesLabel ?? "", c: cc, t: tc,
      cCount: layout.nC, tCount: layout.nT, ...(layout.tLabels?.[tc] ? { tLabel: layout.tLabels[tc] } : {}),
      ...(concat ? { sourceAt: (zi: number, ti: number) => concatSourceAt(concat, zi, ti) } : {}),
      ...(!concat && !isFrameStack && layout.nT > 1 ? { phaseStacks: Array.from({ length: layout.nT }, (_, ti) => layout.zStack(cc, ti)) } : {}),
      ...(concat?.axis === "t"
        ? { phases: { seriesUids: concat.cells.map((cell) => cell.series), current: tc, stack: (ci: number, ti: number) => layout.zStack(ci, ti) } }
        : {}),
    }),
    [patientKey, studyUid, seriesUid, seriesLabel, cc, tc, concat, layout, isFrameStack],
  );

  /**
   * 動画タイルの H1 登録（プラグイン host API）。
   *
   * <p>🚨 **動画に振り分けたシリーズは、プラグインから見えなくなる。** 表示器が Viewer2D では
   * なくなるので {@link registerViewerCommands} の登録が無く、`getTargets()` が空を返す
   * （UVS プラグインの対象が実際に消えた）。動画は W/L も画素取得も持てないが、
   * 「いま何を見ているか」だけは名乗れる——H1 だけを別の登録簿へ入れる。
   *
   * <p>⚠️ `imageId` は空（cornerstone の像が無い）。`sliceCount` は動画の本数ではなく
   * **フレーム数でもない**——ここでは 1 SOP = 1 本として 1 を入れ、フレーム数は
   * プラグインが `/video-metadata` から取る（本体が持っていない値を推測しない）。
   */
  useEffect(() => {
    if (!commandKey || display !== "video") return;
    const first = videoInstances[0];
    if (!first) return;
    return registerViewerTargetInfo(commandKey, () => ({
      patientKey: patientKey ?? "",
      studyUid,
      // 動画タイルは検査日を持っていない（imageId 経由の解決ができない）。**推測しない**。
      studyDate: null,
      seriesUid,
      seriesLabel: seriesLabel ?? "",
      imageId: "",
      sopInstanceUid: first.sopInstanceUid,
      apiBase: apiBase(),
      kind: "video",
      sliceIndex: 0,
      sliceCount: 1,
      c: 0,
      t: 0,
      // シリーズ一覧の Modality はこのコンポーネントに渡って来ていない。空で出す
      // （"US" と決め打ちすると、内視鏡・顕微鏡の動画で嘘になる）。
      modality: "",
    }));
  }, [commandKey, display, videoInstances, patientKey, studyUid, seriesUid, seriesLabel]);

  // 各次元スライダー横のシネ再生ボタン（▶/⏸）。
  const cinePlayBtn = (on: boolean, onToggle: () => void, disabled: boolean, testId?: string) => (
    <button data-testid={testId} onClick={onToggle} disabled={disabled} style={btn} title={t("series.cine")}>
      {on ? "⏸" : "▶"}
    </button>
  );

  // ── encapsulated 動画シリーズ（Video Photographic / Endoscopic / Microscopic）──────────
  //
  // これらは MP4 等を丸ごと DICOM に包んだもので **画素データを持たない**。wadouri を通す
  // Viewer2D（Cornerstone StackViewport）では "The pixel data is missing" になって開けないため、
  // 専用の VideoViewer（`/rendered` の mp4 を VideoViewport / <video> で再生）へ振り分ける。
  // スライス送り・ThickSlab・GridView・ソートは動画では意味を持たないので、この分岐では出さない
  // （VideoViewer が再生・シーク・フレーム送り・速度・ループを自前で持っている）。
  //
  // 判定は StudyList と同じく **先頭インスタンスの SOP Class**。シリーズ内で SOP が混ざることは
  // 通常なく、混在時に一部だけ再生器へ送ると画面が割れるため、代表インスタンスで決める。
  //
  // ⚠ 同じ「DICOM の動画」でも、XA/US のシネは通常の画素データが並んだマルチフレームで、
  //   これは従来どおり Viewer2D のシネ再生で動く（ここには来ない）。
  //
  // 設計: fw/video-viewer-design.md §5.3。
  if (display !== "image") {
    return (
      <div
        ref={rootRef}
        tabIndex={0}
        data-testid="series-viewer-root"
        style={fillHeight ? { ...root, flex: 1, display: "flex", flexDirection: "column", minHeight: 0 } : root}
      >
        {display === "sr" ? (
          // 構造化レポート（SR）。画素を持たないので画像ビューアではなく SrViewer（内容の木を HTML で出す）。
          // 複数インスタンスは「1 SOP = 1 文書」。順に並べる。
          instances.map((inst, i) => (
            <div key={inst.sopInstanceUid} style={{ marginTop: i === 0 ? 0 : 12 }}>
              {instances.length > 1 && (
                <div style={{ fontSize: 12, color: "#5b6773", padding: "0 14px" }}>{t("sr.multi", { index: String(i + 1), total: String(instances.length) })}</div>
              )}
              <SrViewer studyUid={studyUid} seriesUid={seriesUid} sopInstanceUid={inst.sopInstanceUid} />
            </div>
          ))
        ) : display === "video" ? (
          // 複数インスタンスの動画シリーズは「1 SOP = 1 本」。一覧として順に並べる。
          videoInstances.map((inst) => (
            <div key={inst.sopInstanceUid} style={{ marginTop: 8 }}>
              {videoInstances.length > 1 && (
                <div style={{ fontSize: 13, color: "#445" }}>🎞 #{inst.instanceNumber ?? "?"}</div>
              )}
              <VideoViewer sopInstanceUid={inst.sopInstanceUid} commandKey={commandKey} />
            </div>
          ))
        ) : (
          // web(BFF) は `/rendered` が索引ローカルファイルを前提にしていて使えない
          // （fw/video-viewer-design.md §8）。StudyList と同じ案内を出す。
          <div data-testid="series-video-web-notice" style={{ marginTop: 10, fontSize: 13, color: "#8a6d3b" }}>
            🎞 {t("video.webUnsupported")}
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      ref={rootRef}
      tabIndex={0}
      data-testid="series-viewer-root"
      style={fillHeight ? { ...root, flex: 1, display: "flex", flexDirection: "column", minHeight: 0 } : root}
    >
      {concat && (
        <div data-testid="series-concat-banner" style={rangeBanner}>
          <span>
            {concat.axis === "t"
              ? t("series.concat.timeBanner", { parts: concat.labels.join(" → "), phases: concat.layout.nT })
              : t("series.concat.banner", { parts: concat.labels.join(" + "), count: concat.layout.nZ })}
          </span>
          <span data-testid="series-concat-current">
            {(() => {
              if (concat.axis === "t") return t("series.concat.timeCurrent", { part: concat.labels[tc] ?? "", n: tc + 1, total: concat.layout.nT });
              const cell = concat.cells[zc];
              if (!cell) return "";
              const joint = concat.joints.find((j) => j.index === zc);
              const base = t("series.concat.current", { part: concat.labels[cell.partIndex] ?? "" });
              if (!joint) return base;
              const note = joint.gapMm > 0
                ? t("series.concat.gap", { mm: joint.gapMm.toFixed(1) })
                : joint.overlapMm > 0 ? t("series.concat.overlap", { mm: joint.overlapMm.toFixed(1) }) : "";
              return `${base} ${t("series.concat.jointHere")}${note ? ` (${note})` : ""}`;
            })()}
          </span>
        </div>
      )}
      {rangeInfo && (
        <div data-testid="series-range-banner" style={rangeBanner}>
          <span>{t("series.range.banner", { from: rangeInfo.from, to: rangeInfo.to, total: rangeInfo.total })}</span>
          {onRangeEdit && <button type="button" onClick={onRangeEdit}>{t("series.range.edit")}</button>}
          {onRangeClear && <button type="button" onClick={onRangeClear}>{t("series.range.clear")}</button>}
        </div>
      )}
      {!layoutReady ? (
        // レイアウト解決までは Viewer をマウントしない（モザイク等の生画像フラッシュ防止）。
        // この間はスライス送り操作が画面に反映されないため、円形スピナーでロード中と分かるようにする。
        <div style={layoutPending}>
          <LoadingSpinner size={32} />
          <div>{t("common.loading")}</div>
        </div>
      ) : rangeFailure ? (
        <div style={layoutPending} data-testid="series-range-error">
          <div>{t(`series.range.fail.${rangeFailure}`)}</div>
          {onRangeClear && <button type="button" onClick={onRangeClear}>{t("series.range.clear")}</button>}
        </div>
      ) : navOn ? (
        <FourDNavigator
          layout={layout}
          c={cc}
          curZ={z}
          curT={tc}
          onCChange={setC}
          onPick={(nz, nt) => {
            setTIdx(nt);
            setZ(nz);
            setNavOpen(false);
          }}
          onPickRow={(nt) => {
            setTIdx(nt);
            setNavOpen(false);
          }}
        />
      ) : gridOn ? (
        <div style={gridScroll}>
          <div style={{ display: "grid", gridTemplateColumns: `repeat(${gridCols}, minmax(0, 1fr))`, gap: 6 }}>
            {zStack.map((id, i) => (
              <div key={id} data-testid="grid-cell" style={cellBox}>
                <div style={cellCaption}>{i + 1}</div>
                <Viewer2D
                  orientationScheme={orientationScheme}
                  imageIds={[id]}
                  imageIndex={0}
                  overlays={overlays}
                  compact
                  height={CELL_HEIGHT}
                  syncGroupId={syncGroupId}
                  presentationGroup={syncGroupId}
                />
              </div>
            ))}
          </div>
        </div>
      ) : (<>
        {reformatOn && (
          <div style={reformatBadge} data-testid="reformat-badge">
            {t("series.reformat.badge", { o: t(`series.reformat.${orientation}`), k: String(zc + 1), n: String(activeCount) })}
          </div>
        )}
        <Viewer2D presentationGroup={syncGroupId} orientationScheme={orientationScheme} imageIds={displayImageIds} imageIndex={zc} overlays={overlays} fill={fillHeight} chrome={chrome} viewSyncEnabled={syncOn} crossPointTileId={crossPointEligible ? sliceSyncId : undefined} scaleBar={scaleBar} referenceLinesEnabled={referenceLinesEnabled} referenceLabel={referenceLabel} commandKey={commandKey} roiContext={roiContext} renderOverlay={renderFusionOverlay} thickSlab={effectiveThick} reformat={reformatOn} presentationKey={reformat.shownKey} refreshKey={calibVersion} pendingImages={!xaReady} frameStack={!spatialStack} keyImageMarked={keyMarked} />
      </>)}

      {layoutReady && chrome && (
        <button
          type="button"
          data-testid="series-controls-toggle"
          aria-pressed={controlsOpen}
          onClick={toggleControls}
          title={t(controlsOpen ? "series.controls.collapse" : "series.controls.expand")}
          style={controlsToggle}
        >
          {controlsOpen ? "▾" : "▸"} <ToolIcon file={UI_ICON_FILES.settings} size={14} />
          {(cinePlaying || playZ || playC || playT) && (
            <span data-testid="series-controls-playing" title={t("series.controls.playing")}>▶</span>
          )}
        </button>
      )}
      {/* パネルを畳んでいても、ラン（XA の撮影）が複数あることが分かり、切り替えられるようにする。 */}
      {/* タイル（fillHeight）では、ラン切り替えの有無・タイルの幅で画像（黒枠）の高さが変わらないよう、
          固定高さの枠（折り返さない 1 行）に入れる。ランが無いタイルも同じ高さの空き枠を持つ。 */}
      {layoutReady && chrome && !showControls && (otherCount > 1 || fillHeight) && (() => {
        const slider = otherCount > 1 ? (
          <DimSlider
            label={axisLabel(t, otherAxisSpec)}
            dim={layout.tLabels?.[otherIdx] ?? otherAxisSpec.dim}
            idx={otherIdx}
            count={otherCount}
            onChange={setTIdx}
            testId="dim-slider-other-compact"
            nowrap={fillHeight}
          />
        ) : null;
        return fillHeight ? <div style={dimSlot} data-testid="dim-slot">{slider}</div> : slider;
      })()}
      {/* 畳んでいる間も**マウントしたまま隠す**（display:none）。アンマウントすると CineControls の再生が止まる。 */}
      <div style={showControls ? controls : { ...controls, display: "none" }} data-testid="series-controls">
        {/* GridView の操作バー（W/L・Pan・Zoom はドラッグ、回転/反転/Fit はボタン。全セルにリンク）。 */}
        {gridOn && (
          <div style={row}>
            <button onClick={() => linkApply({ zoom: 1, pan: [0, 0] })} style={btn} title={t("viewer.fit")}>
              <ToolIcon file={UI_ICON_FILES.fit} size={16} />
            </button>
            <button onClick={() => gZoom(1 / 1.2)} style={btn} title={t("viewer.zoomOut")}>−</button>
            <button onClick={() => gZoom(1.2)} style={btn} title={t("viewer.zoomIn")}>＋</button>
            <button onClick={gRotate} style={btn} title={t("viewer.rotate")}><ToolIcon file={UI_ICON_FILES.rotate} size={16} /></button>
            <button onClick={gFlipH} style={btn} title={t("viewer.flipH")}><ToolIcon file={UI_ICON_FILES.flipH} size={16} /></button>
            <button onClick={gFlipV} style={btn} title={t("viewer.flipV")}><ToolIcon file={UI_ICON_FILES.flipV} size={16} /></button>
            <button onClick={() => linkApply(FIT_TRANSFORM)} style={btn} title={t("viewer.reset")}>
              <ToolIcon file={UI_ICON_FILES.reset} size={16} />
            </button>
            {isFrameStack && !usCine && (
              <button style={btn} data-testid="xa-pr-open" title={t("xa.pr.title")} onClick={() => setPrDialogOpen(true)}>
                {t("xa.pr.open")}
              </button>
            )}
            <span style={hint}>{t("series.grid.linked")}</span>
          </div>
        )}

        {/* スライダー/シネは Slider モードのみ表示（Grid 中は非表示）。
            **要素数 > 1 の軸だけ描く**（fw/angio-design.md §5.7.4）。これにより単一スライスの
            モダリティ（XA/CR/DX/MG/US 静止画）で「死んだ Z スライダー」が出なくなる。 */}
        {!stackHidden && (
          <>
            {/* スタック軸。実時間再生に意味がある軸（frame）はシネコントロールに差し替える。 */}
            {activeCount > 1 &&
              (stackAxisSpec.kind === "frame" ? (
                <CineControls
                  count={activeCount}
                  index={zc}
                  onIndex={navLocked ? () => {} : setZ}
                  source={xaCineSource}
                  locked={navLocked}
                  onPlayingChange={setCinePlaying}
                />
              ) : (
                <DimSlider
                  label={axisLabel(t, stackAxisSpec)}
                  dim={stackAxisSpec.dim}
                  idx={realList ? Math.max(0, realList.indexOf(zc)) : zc}
                  count={realList ? realList.length : activeCount}
                  onChange={navLocked ? () => {} : realList ? (i) => setZ(realList[i] ?? 0) : setZ}
                  trailing={cinePlayBtn(
                    playZ,
                    () => setPlayZ((p) => !p),
                    activeCount <= 1 || navLocked,
                    "cine-play-z",
                  )}
                  testId="dim-slider-z"
                  ticks={concat ? concat.joints.map((j) => j.index) : undefined}
                />
              ))}
            {layout.nC > 1 && (
              <DimSlider
                label={axisLabel(t, axes.c)}
                dim={layout.cLabels?.[cc] ?? layout.cDimension}
                idx={cc}
                count={layout.nC}
                onChange={setC}
                testId="dim-slider-c"
                trailing={cinePlayBtn(playC, () => setPlayC((p) => !p), layout.nC <= 1)}
              />
            )}
            {otherCount > 1 && (
              <DimSlider
                label={axisLabel(t, otherAxisSpec)}
                dim={layout.tLabels?.[otherIdx] ?? otherAxisSpec.dim}
                idx={otherIdx}
                count={otherCount}
                onChange={setTIdx}
                trailing={cinePlayBtn(playT, () => setPlayT((p) => !p), otherCount <= 1)}
                testId="dim-slider-other"
              />
            )}
            {/* DSA（サブトラクション）: フレーム軸（XA/XRF）のときだけ。fw/angio-design.md §6 */}
            {isFrameStack && !usCine && (
              <>
                <div style={row}>
                  <Check
                    testId="dsa-check"
                    label={t("dsa.enable")}
                    checked={dsaOn}
                    onChange={() => setDsaOn((v) => !v)}
                    disabled={dsaBusy || nZ < 2}
                  />
                  <button
                    style={btn}
                    data-testid="xa-calibration-open"
                    onClick={() => setCalibDialogOpen(true)}
                    title={t("xa.calib.dialogTitle")}
                  >
                    {t("xa.calib.open")}
                  </button>
                  {/* 🔴 **QVA のボタンは外してある**（2026-09-01）。理由は `xaTaskCatalog.ts` の
                      同名の注記を読むこと——報告していた「ネック径」が瘤頸ではなく、嚢状動脈瘤を
                      そもそも表現できない計測モデルだったため。ダイアログ自体は残してあるので、
                      作り直しの結論が出るまでは**導線だけが無い**状態。 */}
                  {/* 左室造影の解析（A5b）。QCA とは段の構成が違うので別ダイアログ（§21.2-3）。 */}
                  <button
                    style={btn}
                    data-testid="qlv-open"
                    disabled={nZ < 3}
                    onClick={() => setQlvDialogOpen(true)}
                    title={t("qlv.title")}
                  >
                    {t("qlv.open")}
                  </button>
                  {/* IVUS / OCT 同期（A8）。断層のシリーズでだけ出す。 */}
                  {isPullbackSeries && (
                    <button
                      style={btn}
                      data-testid="ivus-open"
                      onClick={() => setIvusDialogOpen(true)}
                      title={t("ivus.title")}
                    >
                      {t("ivus.open")}
                    </button>
                  )}
                  {/* TIMI フレームカウント（A15）。径も輪郭も要らないので、
                      2D QCA を済ませていなくても単独で開ける（§24）。 */}
                  <button
                    style={btn}
                    data-testid="timi-open"
                    onClick={() => setTimiDialogOpen(true)}
                    title={t("timi.title")}
                  >
                    {t("xa.task.timi")}
                  </button>
                  {/* 表示状態（GSPS）の読み込み（§14.1）。書き出しは解析ダイアログ側。 */}
                  <button
                    style={btn}
                    data-testid="xa-pr-open"
                    title={t("xa.pr.title")}
                    onClick={() => setPrDialogOpen(true)}
                  >
                    {t("xa.pr.open")}
                  </button>
                  <button
                    style={btn}
                    data-testid="xa-export-mp4"
                    disabled={exportBusy || nZ < 2}
                    title={t("xa.export.mp4.title")}
                    onClick={exportMp4}
                  >
                    {t("xa.export.mp4")}
                  </button>
                  <button
                    style={btn}
                    data-testid="xa-export-frames"
                    disabled={exportBusy || nZ < 1}
                    title={t("xa.export.frames.title")}
                    onClick={exportFrames}
                  >
                    {exportBusy
                      ? t("xa.export.progress", { done: exportDone, total: nZ })
                      : t("xa.export.frames")}
                  </button>
                  {dsaState && (
                    <>
                      <span style={hint} data-testid="dsa-mask">
                        {t("dsa.mask", {
                          frames: dsaState.maskFrames.map((i) => i + 1).join(", "),
                        })}
                      </span>
                      {/* 🔴 同位相マスクが効いていることを必ず出す。出さないと「マスクが
                          フレームごとに変わっている」ことが画面から読めず、上の dsa-mask が
                          フレーム送りで勝手に変わるように見える。 */}
                      {dsaState.framePlan && (
                        <span style={{ ...hint, color: "#69c98a" }} data-testid="dsa-frame-plan">
                          {t("dsa.framePlan", {
                            label: dsaState.framePlanLabel ?? "",
                            n: dsaState.framePlanCovered,
                          })}
                        </span>
                      )}
                      {/* 自動同位相 DSA（§6.8）。🔴 **黙って数秒固まらせない**——準備中も、
                          作れなかった理由も、必ず画面に出す。 */}
                      {autoPhase?.status === "running" && (
                        <span
                          style={{ ...hint, color: "#c08a30", display: "inline-flex", alignItems: "center", gap: 6 }}
                          data-testid="dsa-auto-phase-busy"
                        >
                          {t("dsa.autoPhase.running", { progress: t(`dsa.autoPhase.step.${autoPhase.progress.step}`) })}
                          <ProgressBar
                            done={autoPhase.progress.done}
                            total={autoPhase.progress.total}
                            testId="dsa-auto-phase-bar"
                          />
                        </span>
                      )}
                      {autoPhase?.status === "done" && autoPhase.result.ok && (
                        <span style={{ ...hint, color: "#2f8f4f" }} data-testid="dsa-auto-phase-ok">
                          {/* 🔴 背景の突き合わせでは bpm も振幅も測っていない（追尾経路の量）。
                              「0.0px」と出すと「動いていない」と読まれる（§6.16）。 */}
                          {autoPhase.result.method === "background"
                            ? t("dsa.autoPhase.ok.background", {
                                pre: autoPhase.result.preContrastCount ?? 0,
                                start: (autoPhase.result.contrastStart ?? 0) + 1,
                                matched: autoPhase.result.matchedFrames ?? 0,
                                total: autoPhase.result.totalFrames ?? 0,
                                filled: autoPhase.result.filledFrames ?? 0,
                                score: autoPhase.result.backgroundScore != null
                                  ? autoPhase.result.backgroundScore.toFixed(3) : "—",
                                frac: autoPhase.result.contrastFraction != null
                                  ? (autoPhase.result.contrastFraction * 100).toFixed(1) : "—",
                                aligned: autoPhase.result.alignedFrames ?? 0,
                                rot: autoPhase.result.alignRotationDeg != null
                                  ? autoPhase.result.alignRotationDeg.toFixed(2) : "—",
                              })
                            : t("dsa.autoPhase.ok", {
                            roi: autoPhase.result.roi
                              ? `${autoPhase.result.roi.x0},${autoPhase.result.roi.y0}–${autoPhase.result.roi.x1},${autoPhase.result.roi.y1}`
                              : "—",
                            pre: autoPhase.result.preContrastCount ?? 0,
                            onset: (autoPhase.result.onset ?? 0) + 1,
                            bpm: autoPhase.result.bpm != null ? autoPhase.result.bpm.toFixed(0) : "—",
                            matched: autoPhase.result.matchedFrames ?? 0,
                            total: autoPhase.result.totalFrames ?? 0,
                            start: (autoPhase.result.contrastStart ?? 0) + 1,
                            span: (autoPhase.result.amplitudeSpanPx ?? 0).toFixed(1),
                            clamped: autoPhase.result.clampedFrames ?? 0,
                            filled: autoPhase.result.filledFrames ?? 0,
                            // 🔴 いちばん高い計算（全フレーム × 半解像度のエッジ残差）の結果が、
                            //    これまで画面のどこにも出ていなかった（§6.15）。
                            aligned: autoPhase.result.alignedFrames ?? 0,
                            diff: autoPhase.result.medianAmplitudeDiff != null
                              ? autoPhase.result.medianAmplitudeDiff.toFixed(2)
                              : "—",
                          })}
                        </span>
                      )}
                      {/* 🔑 造影前が真っ黒なのは**壊れているからではない**（自分自身を引いている）。
                          そう書いておかないと「マスクが効いていない」と読まれる——実機で実際に起きた。 */}
                      {autoPhase?.status === "done" && autoPhase.result.contrastStart != null && (
                        <span style={{ ...hint, color: "#2f8f4f" }} data-testid="dsa-self-mask">
                          {t("dsa.autoPhase.selfRange", {
                            last: autoPhase.result.contrastStart,
                            start: autoPhase.result.contrastStart + 1,
                          })}
                        </span>
                      )}
                      {autoPhase?.status === "done" && !autoPhase.result.ok && (
                        <span style={{ ...hint, color: "#b06a20" }} data-testid="dsa-auto-phase-failed">
                          {autoPhase.result.reason === "noMotion"
                            ? t("dsa.autoPhase.failed.noMotion", {
                                span: (autoPhase.result.amplitudeSpanPx ?? 0).toFixed(1),
                              })
                            : autoPhase.result.reason === "noMaskFrames"
                              // 🔑 「作れませんでした」で終えない。**どこを見て何を押すか**まで言う（§6.20）。
                              ? t("dsa.autoPhase.failed.noMaskFrames", {
                                  thinnest: (autoPhase.result.thinnestFrame ?? 0) + 1,
                                })
                              : t(`dsa.autoPhase.failed.${autoPhase.result.reason ?? "trackFailed"}`)}
                        </span>
                      )}
                      <button
                        style={btn}
                        title={t("dsa.setMaskHere.title")}
                        onClick={() => {
                          if (!dsaToken) return;
                          setDsaMaskFrames(dsaToken, [zc]);
                          rebuildDsaMask(dsaToken).then((ok) => {
                            if (ok) refreshDsa(dsaToken, zc);
                          });
                        }}
                      >
                        {t("dsa.setMaskHere")}
                      </button>
                    </>
                  )}
                </div>
                {dsaState && (
                  <div style={row}>
                    <span style={hint} data-testid="dsa-shift">
                      {t("dsa.shift", { dx: dsaState.dx.toFixed(1), dy: dsaState.dy.toFixed(1) })}
                      {dsaState.rotationDeg !== 0 && ` / ${t("dsa.rotation", { deg: dsaState.rotationDeg.toFixed(2) })}`}
                    </span>
                    {/* 🔴 ずらしを当てる範囲（§6.4 の 3 択）。既定は「全部」＝従来の挙動。 */}
                    {(["all", "from", "current"] as const).map((sc) => (
                      <button
                        key={sc}
                        style={dsaScope === sc ? btnOn : btn}
                        data-testid={`dsa-scope-${sc}`}
                        title={t(`dsa.scope.${sc}.title`)}
                        onClick={() => setDsaScope(sc)}
                      >
                        {t(`dsa.scope.${sc}`)}
                      </button>
                    ))}
                    {([
                      ["←", -1, 0],
                      ["→", 1, 0],
                      ["↑", 0, -1],
                      ["↓", 0, 1],
                    ] as const).map(([label, ddx, ddy]) => (
                      <button
                        key={label}
                        style={btn}
                        data-testid={`dsa-shift-${ddx}-${ddy}`}
                        title={t("dsa.shiftStep")}
                        onClick={() => {
                          if (!dsaToken) return;
                          nudgeDsaShift(dsaToken, ddx, ddy, dsaScope, zc);
                          refreshDsa(dsaToken, zc);
                        }}
                      >
                        {label}
                      </button>
                    ))}
                    {/* 🔴 回転は**常に出す**（2026-09-23・利用者の指示）。以前は「回す」チェックの
                        裏に隠れていたが、同じチェックが「エッジで合わせる」の回転探索も
                        兼ねていて、1 つの操作に 2 つの意味があった。 */}
                    {([["↺", -0.2], ["↻", 0.2]] as const).map(([label, ddeg]) => (
                      <button
                        key={label}
                        style={btn}
                        data-testid={`dsa-rotate-${ddeg}`}
                        title={t("dsa.rotateStep")}
                        onClick={() => {
                          if (!dsaToken) return;
                          nudgeDsaRotation(dsaToken, ddeg, dsaScope, zc);
                          refreshDsa(dsaToken, zc);
                        }}
                      >
                        {label}
                      </button>
                    ))}
                    <button
                      style={btn}
                      data-testid="dsa-auto-align"
                      title={t("dsa.autoAlign.title")}
                      onClick={() => {
                        if (!dsaToken) return;
                        setDsaBusy(true);
                        autoAlignDsa(dsaToken, zc, dsaScope)
                          .then(() => refreshDsa(dsaToken, zc))
                          .finally(() => setDsaBusy(false));
                      }}
                      disabled={dsaBusy}
                    >
                      {t("dsa.autoAlign")}
                    </button>
                    {/* エッジで合わせる（A16 Phase 3）。ZNCC なので輝度が変わっても効く
                        ＝同位相マスクのように別の心拍・別のランから来たマスクに強い（§6.7.4）。 */}
                    <button
                      style={btn}
                      data-testid="dsa-align-edges"
                      title={t("dsa.alignEdges.title")}
                      onClick={() => {
                        if (!dsaToken) return;
                        setDsaBusy(true);
                        // 🔴 回転も**常に**探す。チェックで切り替えていたのをやめたので、
                        //    ここが「回すかどうか」の唯一の決定である（§6.17）。
                        alignDsaOnEdges(dsaToken, zc, dsaScope, { maxRotationDeg: 3 })
                          .then((r) => {
                            // 🔴 合わせられなかったら**理由を出す**（黙って何も起きないようにしない）。
                            if (r && !r.reliable) emitToast(t(`dsa.alignEdges.failed.${r.reason ?? "lowScore"}`));
                            refreshDsa(dsaToken, zc);
                          })
                          .finally(() => setDsaBusy(false));
                      }}
                      disabled={dsaBusy}
                    >
                      {t("dsa.alignEdges")}
                    </button>
                    {/* 自動位置合わせ（§5-G）。計画と一緒にエッジ ZNCC の残差を先回りで計算して
                        あるので、**切り替えは即座**——再計算は起きない。 */}
                    {dsaState.autoAlignAvailable && (
                      <Check
                        testId="dsa-auto-align-toggle"
                        title={t("dsa.autoAlignPlan.title")}
                        label={t("dsa.autoAlignPlan")}
                        checked={dsaState.autoAlign}
                        onChange={() => {
                          if (!dsaToken) return;
                          setDsaAutoAlign(dsaToken, !dsaState.autoAlign);
                          refreshDsa(dsaToken, zc);
                        }}
                      />
                    )}
                    {/* 🔑 DSA の入口から開く。追尾は「前処理の内訳」として中に畳んである。 */}
                    <button
                      style={btn}
                      data-testid="dsa-diagnose"
                      title={t("xadsa.title")}
                      onClick={() => setDsaDiagOpen(true)}
                    >
                      {t("xadsa.open")}
                    </button>
                    {/* 🔴 押してから中身が揃うまで数秒かかる。**押した瞬間から**動いていることを見せる。 */}
                    {dsaDiagOpen && dsaResiduals == null && (
                      <ProgressBar
                        done={dsaResidualProgress?.done}
                        total={dsaResidualProgress?.total}
                        testId="dsa-diagnose-bar"
                        width={70}
                      />
                    )}
                    <button
                      style={btn}
                      data-testid="dsa-reset-nudge"
                      title={t("dsa.resetNudge.title")}
                      onClick={() => {
                        if (!dsaToken) return;
                        // 🔴 手動層とラン全体を**まとめて**戻す。以前はここで 2 つ並べて
                        //    呼んでおり、回転だけ消し忘れていた（適用範囲「全部」で回した分）。
                        resetDsaRigid(dsaToken);
                        refreshDsa(dsaToken, zc);
                      }}
                    >
                      {t("dsa.resetNudge")}
                    </button>
                    <Check
                      testId="dsa-log-check"
                      label={t("dsa.logarithmic")}
                      checked={dsaState.logarithmic}
                      onChange={() => {
                        if (!dsaToken || !dsaState) return;
                        setDsaLogarithmic(dsaToken, !dsaState.logarithmic);
                        refreshDsa(dsaToken, zc);
                      }}
                    />
                    {/* 🔴 実装はあったのに画面に出ておらず、マスクを手で選ぶと黙って off に
                        戻っていた（§6.15）。状態が見えないと「自分で選んだら先頭が明るく
                        なった」という理由の読めない挙動になる。 */}
                    <Check
                      testId="dsa-level-match-check"
                      label={t("dsa.levelMatch")}
                      title={t("dsa.levelMatch.title")}
                      checked={dsaState.levelMatch}
                      onChange={() => {
                        if (!dsaToken || !dsaState) return;
                        setDsaLevelMatch(dsaToken, !dsaState.levelMatch);
                        refreshDsa(dsaToken, zc);
                      }}
                    />
                    {dsaResidual != null && (
                      <span style={hint} data-testid="dsa-residual" title={t("dsa.residual.title")}>
                        {t("dsa.residual", { v: formatResidual(dsaResidual) })}
                      </span>
                    )}
                  </div>
                )}
              </>
            )}
            {/* 断面の向き（原画像・軸位・冠状・矢状）。使えない形式は無効＋理由。 */}
            {spatialStack && (
              <div style={row} data-testid="reformat-row">
                <span style={hint}>{t("series.reformat.label")}</span>
                {REFORMAT_ORIENTATIONS.map((o) => {
                  const off = o !== "native" && !reformat.availability.ok;
                  const active = (reformatOn ? orientation : "native") === o;
                  return (
                    <button
                      key={o}
                      type="button"
                      data-testid={`reformat-${o}`}
                      aria-pressed={active}
                      disabled={off}
                      title={off && !reformat.availability.ok ? t(`series.reformat.off.${reformat.availability.reason}`) : t(`series.reformat.tip.${o}`)}
                      onClick={() => requestOrientation(o, true)}
                      style={{
                        ...selectBox,
                        cursor: off ? "not-allowed" : "pointer",
                        fontWeight: active ? 700 : 400,
                        background: active ? "#FF6900" : undefined,
                        color: active ? "#fff" : undefined,
                        opacity: off ? 0.5 : 1,
                      }}
                    >
                      {t(`series.reformat.${o}`)}
                    </button>
                  );
                })}
                {reformat.loading && (
                  <span style={hint} data-testid="reformat-loading">{t("series.reformat.loading")}</span>
                )}
                {!reformat.availability.ok && (
                  <span style={hint} data-testid="reformat-unavailable">
                    {t(`series.reformat.off.${reformat.availability.reason}`)}
                  </span>
                )}
              </div>
            )}
            {/* ThickSlab（デジタルスライス厚）: On/Off ＋ 厚み選択。SliderView かつ空間スライス軸のみ。 */}
            {spatialStack && (
            <div style={row}>
              <Check
                label={t("series.thickSlab")}
                checked={thickSlabOn}
                onChange={() => setThickSlabOn((v) => !v)}
                disabled={!thickUiAvailable}
              />
              <select
                value={thickSlabMm}
                disabled={!thickSlabOn || !thickUiAvailable}
                onChange={(e) => setThickSlabMm(Number(e.target.value))}
                style={selectBox}
                title={t("series.thickSlab.title")}
                data-testid="thickslab-thickness"
              >
                {thickSlabThicknessesFor(thickSlabProj).map((mm) => (
                  <option key={mm} value={mm}>
                    {mm.toFixed(1)} mm
                  </option>
                ))}
              </select>
              <select
                value={thickSlabProj}
                disabled={!thickSlabOn || !thickUiAvailable}
                onChange={(e) => {
                  const p = e.target.value as SlabProjection;
                  setThickSlabProj(p);
                  // 平均に戻したとき、MIP 専用の厚い選択肢のままだと select が空表示になるので丸める。
                  if (!thickSlabThicknessesFor(p).includes(thickSlabMm)) setThickSlabMm(defaultSlabThickness(p));
                }}
                style={selectBox}
                title={t("series.thickSlab.proj.title")}
                data-testid="thickslab-projection"
              >
                {SLAB_PROJECTIONS.map((p) => (
                  <option key={p} value={p}>
                    {t(`series.thickSlab.proj.${p.toLowerCase()}`)}
                  </option>
                ))}
              </select>
              {thickSlabOn && thickAvailable && thickOriginal && (
                <span style={hint}>{t("series.thickSlab.off")}</span>
              )}
              {!thickAvailable && (
                <span style={hint} data-testid="thick-slab-unavailable">
                  {t(gappedConcat ? "series.thickSlab.concatGap" : "series.thickSlab.unavailable")}
                </span>
              )}
            </div>
            )}
          </>
        )}

        {/* オーバーレイ On/Off。列数ドロップダウン（Reset=SliderView, 1〜7=GridView）。 */}
        <div style={row}>
          <Check testId="overlay-check-text" label={t("series.ov.text")} checked={overlays.text} onChange={() => toggle("text")} />
          <Check testId="overlay-check-caliper" label={t("series.ov.caliper")} checked={overlays.caliper} onChange={() => toggle("caliper")} />
          <Check testId="overlay-check-orientation" label={t("series.ov.orientation")} checked={overlays.orientation} onChange={() => toggle("orientation")} />
          <Check label={t("series.ov.roi")} checked={overlays.roi} onChange={() => toggle("roi")} disabled />
          <select
            data-testid="grid-columns-select"
            value={gridOn ? gridCols : 0}
            disabled={gridDisabled || reformatOn}
            onChange={(e) => switchMode(Number(e.target.value))}
            style={selectBox}
          >
            <option value={0}>{t("series.grid.reset")}</option>
            {[1, 2, 3, 4, 5, 6, 7].map((n) => (
              <option key={n} value={n}>{n}</option>
            ))}
          </select>
          {gridDisabled && <span style={hint}>{t("series.grid.disabled")}</span>}
          <button
            type="button"
            data-testid="fourd-toggle"
            aria-pressed={navOn}
            disabled={!navAvail.ok || reformatOn}
            title={navAvail.ok ? t("series.fourd.toggle") : t(`series.fourd.unavailable.${navAvail.reason}`)}
            onClick={() => {
              if (!navOn) setGridCols(0);
              setNavOpen(!navOn);
            }}
            style={{ ...selectBox, fontWeight: navOn ? 700 : 400 }}
          >
            4D
          </button>
        </div>
      </div>
      {prDialogOpen && (
        <XaPresentationDialog
          studyUid={studyUid}
          sopInstanceUid={sopUidFromImageId(zStack[zc] ?? "") ?? null}
          frameCount={nZ}
          signedInput={voiInputSigned(zStack[zc] ?? "")}
          toneLock={dsaOn ? "dsa" : presentationToneLocked(syncGroupId) ? "color" : null}
          onApply={(plan) => applyPresentation(plan)}
          onClose={() => setPrDialogOpen(false)}
        />
      )}
      {calibDialogOpen && displayImageIds[zc] && (
        <XaCalibrationDialog
          imageId={displayImageIds[zc]}
          seriesUid={seriesUid}
          saveContext={{
            studyUid,
            // 保存の参照先は合成 imageId ではなく**ネイティブフレーム**の元インスタンス。
            sopInstanceUid: sopUidFromImageId(zStack[zc] ?? ""),
            frameIndex: zc,
            dsa: dsaState ? { maskFrames: dsaState.maskFrames, dx: dsaState.dx, dy: dsaState.dy } : null,
          }}
          onClose={() => setCalibDialogOpen(false)}
          // 校正が変わったら表示（スケールバー・計測ラベル）を作り直す。
          // DSA 中は合成 imageId の版番号、非 DSA でも refreshKey でスタックを初期化し直す。
          onCalibrated={() => {
            setDsaVersion((v) => v + 1);
            setCalibVersion((v) => v + 1);
          }}
        />
      )}
      {qlvDialogOpen && displayImageIds.length > 0 && (
        <XaQlvDialog
          imageIds={displayImageIds}
          seriesUid={seriesUid}
          saveContext={{
            studyUid,
            // 保存の参照先は合成 imageId ではなく**ネイティブフレーム**の元インスタンス。
            // 🔴 QLV には解析状態の保存（§14.5）をまだ入れていない。QCA/QVA と手修正の
            //    作りが違う（ED/ES の輪郭）ので、同じ器に入れる前に鍵の設計が要る。
            sopInstanceUidAt: (i) => sopUidFromImageId(zStack[i] ?? "") ?? null,
          }}
          frameTimeMs={fps > 0 ? 1000 / fps : null}
          onClose={() => setQlvDialogOpen(false)}
          // ⚠️ XA（isFrameStack）では**表示中のフレームは `z`**（`tIdx` は Run 軸）。
          //    `setTIdx` を渡すと「フレームを合わせたつもりで別のランへ飛ぶ」。
          onGoToFrame={setZ}
        />
      )}
      {ivusDialogOpen && displayImageIds.length > 0 && (
        <XaIvusSyncDialog
          imageIds={displayImageIds}
          studyUid={studyUid}
          seriesUid={seriesUid}
          mode={mode}
          currentFrame={z}
          onClose={() => setIvusDialogOpen(false)}
          onGoToFrame={setZ}
        />
      )}
      {timiDialogOpen && displayImageIds.length > 0 && (
        <XaTimiDialog
          imageIds={displayImageIds}
          seriesUid={seriesUid}
          saveContext={{
            studyUid,
            sopInstanceUidAt: (i) => sopUidFromImageId(zStack[i] ?? "") ?? null,
          }}
          // 🔴 fps ではなく材料を丸ごと渡す。fps だけだと「既定値に落ちたのか」が
          //    分からず、30fps 換算をしてよいか判断できない（§24.2）。
          cine={xaCineSource}
          currentFrame={z}
          subtracted={!!dsaToken}
          onClose={() => setTimiDialogOpen(false)}
          onGoToFrame={setZ}
        />
      )}
      {dsaDiagOpen && zStack.length > 1 && (
        <XaDsaDialog
          // 🔴 **ネイティブの** zStack を渡す（displayImageIds ではない）。DSA の差分は
          //    追尾したい骨・横隔膜をまさに消すので、差分画像を追尾しても何も残っていない。
          imageIds={zStack}
          seriesLabel={seriesLabel ?? ""}
          cine={xaCineSource}
          currentFrame={z}
          runs={maskRuns}
          currentRun={otherIdx}
          dsaActive={!!dsaToken}
          dsaOnset={dsaState?.onset ?? null}
          planLabel={dsaState?.framePlan ? dsaState.framePlanLabel : null}
          autoPhase={autoPhase?.status === "done" ? autoPhase.result : null}
          dsaPlan={dsaPlanEntries}
          residuals={dsaResiduals}
          dsaToken={dsaToken}
          dsaVersion={dsaVersion}
          residualProgress={dsaResidualProgress}
          onClose={() => setDsaDiagOpen(false)}
          onGoToFrame={setZ}
          onApplyPlan={(plan: (DsaFramePlanEntry | null)[], label: string) => {
            if (!dsaToken) return;
            if (setDsaFramePlan(dsaToken, plan, label)) refreshDsa(dsaToken, z);
          }}
          onClearPlan={() => {
            if (!dsaToken) return;
            if (setDsaFramePlan(dsaToken, null, null)) refreshDsa(dsaToken, z);
          }}
        />
      )}
    </div>
  );
}

/**
 * 背景残差の表示。
 *
 * <p>対数変換ありの DSA では差分が 0.0x のオーダーになるため、`toFixed(1)` だと**常に "0.0"** で
 * シフトを変えても数値が動かない（実機で発覚）。有効数字 3 桁で出す。
 */
function formatResidual(v: number): string {
  if (!Number.isFinite(v)) return "—";
  if (v === 0) return "0";
  const abs = Math.abs(v);
  if (abs >= 100) return v.toFixed(0);
  if (abs >= 1) return v.toFixed(2);
  return v.toPrecision(3);
}

/**
 * 軸ラベルの表示名。backend が供給する label（"Z"/"Run"/"Frame"）に訳があればそれを使い、
 * 無ければ label をそのまま出す（未知の軸でも壊れない）。
 */
function axisLabel(t: (key: string) => string, axis: AxisSpec): string {
  const key = `series.axis.${axis.label}`;
  const translated = t(key);
  return translated === key ? axis.label : translated;
}

function DimSlider({
  label,
  dim,
  idx,
  count,
  onChange,
  trailing,
  testId,
  ticks,
  nowrap,
}: {
  label: string;
  dim?: string | null;
  idx: number;
  count: number;
  onChange: (v: number) => void;
  trailing?: React.ReactNode;
  testId?: string;
  /** スライダー上に目盛りを出す位置（連結の継ぎ目）。 */
  ticks?: number[];
  /** 折り返さず 1 行に収める（固定高さの枠の中で使う）。 */
  nowrap?: boolean;
}) {
  const listId = ticks && ticks.length > 0 && testId ? `${testId}-ticks` : undefined;
  return (
    <div style={nowrap ? { ...row, flexWrap: "nowrap", width: "100%" } : row}>
      <span style={dimLabel}>
        {label} {idx + 1}/{count}
        {dim ? ` (${dim})` : ""}
      </span>
      <input
        data-testid={testId}
        type="range"
        min={0}
        max={Math.max(0, count - 1)}
        value={idx}
        disabled={count <= 1}
        onChange={(e) => onChange(Number(e.target.value))}
        style={{ flex: 1 }}
        list={listId}
      />
      {listId && <datalist id={listId} data-testid={`${testId}-ticks`}>{ticks!.map((v) => <option key={v} value={v} />)}</datalist>}
      <IndexJump count={count} onJump={onChange} testId={testId ? `${testId}-jump` : undefined} />
      {trailing}
    </div>
  );
}

function Check({
  label,
  checked,
  onChange,
  disabled,
  testId,
  title,
}: {
  label: string;
  checked: boolean;
  onChange: () => void;
  disabled?: boolean;
  testId?: string;
  title?: string;
}) {
  return (
    <label
      title={title}
      style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 12, color: disabled ? "#9aa6b2" : "#33404d" }}
    >
      <input data-testid={testId} type="checkbox" checked={checked} onChange={onChange} disabled={disabled} />
      {label}
    </label>
  );
}

const root: React.CSSProperties = { outline: "none" };
// 断面（再構成）の表示中であることを常に示す帯。原画像と取り違えて計測・診断しないため。
const reformatBadge: React.CSSProperties = {
  alignSelf: "flex-start",
  fontSize: 12,
  fontWeight: 600,
  color: "#fff",
  background: "#FF6900",
  borderRadius: 4,
  padding: "2px 8px",
  marginBottom: 4,
};
// ツールパネル（スライダー群）の開閉バー。画像・ツールボタン群の下に全幅で置く。
const controlsToggle: React.CSSProperties = {
  marginTop: 6,
  alignSelf: "flex-start",
  display: "inline-flex",
  alignItems: "center",
  gap: 4,
  padding: "2px 8px",
  fontSize: 12,
  border: "1px solid #cdd5de",
  borderRadius: 4,
  background: "#f7f9fb",
  color: "#33404d",
  cursor: "pointer",
};
// レイアウト解決待ちのプレースホルダ（Viewer と同じ黒背景。生モザイクを描かないためのゲート）。
const rangeBanner: React.CSSProperties = {
  display: "flex", alignItems: "center", gap: 8, padding: "2px 8px", fontSize: 12,
  background: "#fff6e0", borderBottom: "1px solid #e8d49a", color: "#6b4a00", flex: "none",
};
const layoutPending: React.CSSProperties = {
  flex: 1,
  minHeight: 240,
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  justifyContent: "center",
  gap: 10,
  background: "#000",
  color: "#5b6b7a",
  fontSize: 13,
};
const controls: React.CSSProperties = {
  marginTop: 8,
  padding: "10px 12px",
  background: "#f7f9fb",
  border: "1px solid #e1e7ee",
  borderRadius: 6,
  display: "flex",
  flexDirection: "column",
  gap: 8,
};
/**
 * 操作行。**必ず折り返す**（`flexWrap`）。
 *
 * <p>アンギオ（XA）の行はボタンが 8 個以上並ぶ。折り返さないと flex が**ボタンだけを縮め**、
 * 文字は縮まないのでラベルが枠からはみ出す（実機で判明・2026-08-27）。
 * 併せて {@link btn} 側で `flexShrink: 0` と `whiteSpace: "nowrap"` を指定し、
 * 「ボタンは自然な幅を保ち、入り切らなければ次の行へ送る」に統一する。
 */
// タイル内でラン切り替えスライダーを置く枠の高さ。スライダー 1 行（入力欄込み）が収まる高さ。
const DIM_SLOT_PX = 24;
const dimSlot: React.CSSProperties = {
  flex: "none", height: DIM_SLOT_PX, boxSizing: "border-box", display: "flex", alignItems: "center", overflow: "hidden", marginTop: 6,
};
const row: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  flexWrap: "wrap",
  // ⚠ ショートハンドの `gap` と長い方（`rowGap`）を**混ぜない**。React は再レンダで
  //    片方だけが消えると警告を出す（"Removing a style property during rerender"）。
  //    行間と列間で値が違うので、最初から両方を長い方で書く。
  columnGap: 10,
  rowGap: 6,
};
const dimLabel: React.CSSProperties = {
  fontSize: 12,
  color: "#5a6672",
  fontVariantNumeric: "tabular-nums",
  minWidth: 52,
};
/** DSA のピクセルシフトに使う矢印（`Alt` 付き。素の矢印はスライス送り）。 */
const DSA_ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

const btn: React.CSSProperties = {
  minWidth: 34,
  padding: "3px 8px",
  border: "1px solid #cdd5de",
  borderRadius: 6,
  background: "#fff",
  cursor: "pointer",
  fontSize: 13,
  // ラベルを 1 行に保ち、狭いときは縮むのではなく次の行へ送る（`row` の flexWrap と対）。
  whiteSpace: "nowrap",
  flexShrink: 0,
};
/** 選択中のトグルボタン（ずらしの適用範囲）。 */
const btnOn: React.CSSProperties = { ...btn, background: "#2b8aef", color: "#fff", borderColor: "#2b8aef" };
const selectBox: React.CSSProperties = {
  padding: "3px 6px",
  border: "1px solid #cdd5de",
  borderRadius: 6,
  background: "#fff",
  fontSize: 13,
  flexShrink: 0,
};
const hint: React.CSSProperties = { fontSize: 12, color: "#9aa6b2" };
const gridScroll: React.CSSProperties = {
  maxHeight: "72vh",
  overflowY: "auto",
  padding: 6,
  background: "#0c0f12",
  border: "1px solid #2a2f35",
  borderRadius: 6,
};
const cellBox: React.CSSProperties = { display: "flex", flexDirection: "column" };
const cellCaption: React.CSSProperties = {
  fontSize: 11,
  color: "#9aa6b2",
  padding: "0 2px 2px",
  fontVariantNumeric: "tabular-nums",
};
