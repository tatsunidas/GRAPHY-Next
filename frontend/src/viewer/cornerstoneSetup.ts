/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// Cornerstone3D の初期化（1 度だけ）。
// - core.init(): レンダリング基盤。
// - dicomImageLoader.init(): wadouri / wadors の画像ローダ登録＋デコード用 Web Worker 構成。
//   CSP は wasm-unsafe-eval / worker-src blob: を許可済み（圧縮 TS はワーカ＋WASM でデコード）。
import { init as coreInit, cache } from "@cornerstonejs/core";
import dicomImageLoader from "@cornerstonejs/dicom-image-loader";
import { installXaLoaderGuard } from "./xaLoaderGuard";
import { installOverlayMatch } from "./overlayMatch";
import { registerModalityLutProvider } from "./modalityLut";
import { geometrySourceOf, registerFunctionalGroupValuesProvider } from "./enhancedFunctionalGroups";
import {
  DEFAULT_VOLUME_MAX_MB,
  normalizeVolumeMaxMb,
  setAppliedVolumeMaxMb,
  volumeMaxBytes,
} from "./volumeMemory";
import { mergeAnnotationDefaults } from "./annotationFont";
import { resolveVolumeBudgetMb } from "./volumeMemoryGuard";
import { registerSegMetadataProvider } from "./segMetadata";
import { setSpacingBetweenSlicesReader } from "./sliceInfoMeta";
import { setPixelPaddingReader, storedPaddingRange } from "./pixelPadding";
import { registerThickSlabLoader } from "./thickSlab";
import { registerReformatLoader } from "./reformat";
import { registerPluginVolumeLoader } from "../plugins/pluginVolumeScheme";
import { loaderSpacingFor, registerXaCalibrationProvider } from "./xaCalibrationProvider";
import { registerManualSpacingProvider } from "./manualSpacing";
import { registerLoaderSpacing } from "./roiRestore";
import { registerDsaLoader } from "./dsaLoader";
import { WandTool } from "./wandTool";
import { CrossPointTool } from "./crossPointTool";
import { LassoTool } from "./lassoTool";
import { RoiRangeTool } from "./roiRangeSelect";
import { LevelSetTool } from "./levelSetsTool";
import { installSegDebug } from "./segDebug";
import {
  init as toolsInit,
  addTool,
  PanTool,
  ZoomTool,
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
  PaintFillTool,
  RegionSegmentTool,
  RegionSegmentPlusTool,
  RectangleScissorsTool,
  CircleScissorsTool,
  SphereScissorsTool,
  RectangleROIThresholdTool,
  CrosshairsTool,
  StackScrollTool,
  TrackballRotateTool,
  OrientationMarkerTool,
  segmentation as csSeg,
  annotation as csAnnotation,
  Enums as csToolsEnums,
} from "@cornerstonejs/tools";
import { installExactAngles } from "./angleExact";
import { GraphyWindowLevelTool } from "./windowLevelTool";
import {
  FreeLineRoiTool,
  FreehandRoiTool,
  PolygonRoiTool,
  PolylineRoiTool,
} from "./roiContourTools";
import { PointRoiTool } from "./pointRoiTool";

// wadouri の imagePlaneModule は SpacingBetweenSlices(0018,0088) を持たないので、キャッシュ済みデータセットから生で読む
// （符号付き。NM では負がありうる）。奥行きの決め方（sliceGeometry）の入力になる。
setSpacingBetweenSlicesReader((imageId) => {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const wadouri = (dicomImageLoader as any).wadouri;
    const { url } = wadouri.parseImageId(imageId);
    const v = geometrySourceOf(wadouri.dataSetCacheManager.get(url), imageId, "x00180088")?.floatString?.("x00180088");
    return typeof v === "number" && Number.isFinite(v) && v !== 0 ? v : undefined;
  } catch {
    return undefined;
  }
});

/** 画素が濃度ではないもの（Segmentation・Parametric Map）。余白の規則は当てない。 */
const NOT_IMAGE_SOP_CLASSES = new Set([
  "1.2.840.10008.5.1.4.1.1.66.4",
  "1.2.840.10008.5.1.4.1.1.66.7",
  "1.2.840.10008.5.1.4.1.1.30",
]);

// 余白の宣言（PixelPaddingValue・PixelPaddingRangeLimit）も、読み込みの層の metaData には無いので生で読む。
// 値の型は US か SS（PixelRepresentation で決まる。Implicit VR ではタグから分からない）。
setPixelPaddingReader((imageId) => {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const loader = dicomImageLoader as any;
    if (imageId.startsWith("wadors:")) {
      const meta = loader.wadors.metaDataManager.get(imageId);
      const num = (tag: string): number | undefined => {
        const v = meta?.[tag]?.Value?.[0];
        return v === undefined ? undefined : Number(v);
      };
      if (NOT_IMAGE_SOP_CLASSES.has(String(meta?.["00080016"]?.Value?.[0]))) return null;
      return storedPaddingRange(num("00280120"), num("00280121"));
    }
    const { url } = loader.wadouri.parseImageId(imageId);
    const ds = loader.wadouri.dataSetCacheManager.get(url);
    if (!ds?.elements?.x00280120 || NOT_IMAGE_SOP_CLASSES.has(ds.string("x00080016"))) return null;
    const signed = ds.uint16("x00280103") === 1;
    const num = (tag: string): number | undefined => (signed ? ds.int16(tag) : ds.uint16(tag));
    return storedPaddingRange(num("x00280120"), num("x00280121"));
  } catch {
    return null;
  }
});

/**
 * マスク（labelmap）のグローバル既定スタイルを適用する。新規マスクの塗り不透明度（fillAlpha 0..1）・
 * アウトライン幅（outlineWidth）の既定になる。環境設定（viewer.maskFillOpacity / maskOutlineWidth）を
 * 読み込んだ後に呼び出して上書きする。
 */
export function applyGlobalLabelmapStyle(style: { outlineWidth?: number; fillAlpha?: number }): void {
  try {
    csSeg.segmentationStyle.setStyle(
      { type: csToolsEnums.SegmentationRepresentations.Labelmap },
      style,
    );
  } catch {
    /* ignore */
  }
}

/**
 * 計測 ROI（annotation）のグローバル既定スタイルを適用する。新規に描く注釈の色・線幅・文字の既定になる
 * （描画のたびに既定が読まれるので、すでにある注釈にも再描画で効く）。
 * `setDefaultToolStyles` は既定を丸ごと置換するため、既存既定にマージする。
 */
export function applyGlobalAnnotationStyle(style: {
  colorHex?: string;
  lineWidth?: number;
  fontSizePx?: number;
  fontFamilyKey?: string;
}): void {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const cfg = csAnnotation.config.style as any;
    const cur = cfg.getDefaultToolStyles?.() ?? {};
    // 上流は既定の `global`（とツール名の下）だけを読む。最上位へ書いても効かない（色・線幅が効かなかった原因）。
    const g = mergeAnnotationDefaults((cur as { global?: Record<string, unknown> }).global, style);
    if (g) cfg.setDefaultToolStyles?.({ ...cur, global: g });
  } catch {
    /* ignore */
  }
}

/**
 * Cornerstone の画像キャッシュ上限（＝ボリューム構築のバジェット）を明示設定する。
 *
 * <p>cornerstone の既定は 3GB（`cache.js` の `3 * ONE_GB`）で、これまで
 * `setMaxCacheSize()` をどこからも呼んでいなかったため<b>設定値と実際の上限が乖離</b>していた。
 * 環境設定 `viewer.volumeMaxMb` と一致させるのが目的（`fw/volume-memory-guard.md` V1）。
 */
export function applyVolumeCacheLimit(maxMb: number): void {
  const mb = normalizeVolumeMaxMb(maxMb);
  try {
    cache.setMaxCacheSize(volumeMaxBytes(mb));
    setAppliedVolumeMaxMb(mb);
  } catch {
    /* 上限設定に失敗しても初期化は続行（既定の 3GB のまま） */
  }
}

let initPromise: Promise<void> | null = null;

/** 冪等な初期化。複数の Viewer2D から呼ばれても 1 回だけ実行する。 */
export function ensureCornerstoneInitialized(): Promise<void> {
  if (!initPromise) {
    initPromise = (async () => {
      await coreInit();
      // 画像キャッシュ上限を明示する。まず既定値を即時適用し、バジェットが解決したら上書きする
      // （設定/IPC の往復で初期表示を待たせない）。解決前に始まったボリューム構築は既定値で走る。
      // 決定順は resolveVolumeBudgetMb（設定 → 実搭載量×安全率 → 既定値）。
      applyVolumeCacheLimit(DEFAULT_VOLUME_MAX_MB);
      void resolveVolumeBudgetMb()
        .then(applyVolumeCacheLimit)
        .catch(() => {
          /* 既定のまま */
        });
      // メインスレッドを塞がないようワーカ数は CPU-1（最大 4）に抑える。
      const maxWebWorkers = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 4) - 1));
      dicomImageLoader.init({ maxWebWorkers });
      installXaLoaderGuard();
      installOverlayMatch();
      registerModalityLutProvider();
      registerFunctionalGroupValuesProvider(
        (url) => dicomImageLoader.wadouri.dataSetCacheManager.get(url),
        (type, imageId, ds) => dicomImageLoader.wadouri.metaData.metadataForDataset(type, imageId, ds),
      );
      // ツール基盤と、affine 変換（Pan/Zoom）を担うツールをグローバル登録（1 回だけ）。
      toolsInit();
      addTool(PanTool);
      addTool(ZoomTool);
      addTool(GraphyWindowLevelTool);
      // 計測（ROI）ツール。各 base ビューポートのツールグループへ後で追加し、setActiveTool で切替。
      addTool(LengthTool);
      // RECIST 1.1 の標準計測（長径＋それに直交する短径を 1 つの注釈で持つ）。
      // プラグイン host API の H5 は、この 2 軸を measurements.length / shortAxis として返す。
      addTool(BidirectionalTool);
      installExactAngles(AngleTool, CobbAngleTool);
      addTool(AngleTool);
      addTool(CobbAngleTool);
      addTool(MagnifyTool);
      addTool(EllipticalROITool);
      addTool(CircleROITool);
      addTool(RectangleROITool);
      addTool(ProbeTool);
      // テキスト注釈（文字だけ／矢印付き）。文字の入力は本体の入力欄（viewer/textAnnotationTools.ts）。
      addTool(LabelTool);
      addTool(ArrowAnnotateTool);
      // ImageJ 由来の polygon/freehand ROI 描画用（インポート再構築の受け皿）。
      addTool(PlanarFreehandROITool);
      // 輪郭系 ROI（ポリゴン/フリーハンド × 閉じる/閉じない）。同じクラスを別名で登録して
      // 「閉じる／閉じない」を分けている（viewer/roiContourTools.ts）。
      addTool(PolygonRoiTool);
      addTool(PolylineRoiTool);
      addTool(FreehandRoiTool);
      addTool(FreeLineRoiTool);
      // 輪郭の押し整え（上流の SculptorTool。対象はフリーハンド・フリーライン。viewer/roiContourTools.ts）。
      addTool(SculptorTool);
      addTool(PointRoiTool);
      // セグメンテーション（Mask）編集: ROI ブラシ/消しゴム（2D 円 / 3D 球ストラテジ）。
      addTool(BrushTool);
      // セグメンテーション拡充（segmentation-tools-design.md）。3D 系ツールは stack labelmap から
      // on-demand で volume 化して動く（Cornerstone3D の EnsureSegmentationVolumeFor3DManipulation。
      // 規則的ボリュームでない場合は例外→2D フォールバック）。VolumeViewport 移行は不要。
      addTool(PaintFillTool); // Wand 2D: スライス内 flood fill
      addTool(RegionSegmentTool); // 領域成長（growCut ベース）
      addTool(RegionSegmentPlusTool); // 領域成長＋（seed 自動）
      addTool(RectangleScissorsTool);
      addTool(CircleScissorsTool);
      addTool(SphereScissorsTool); // 3D 球で fill/erase
      addTool(LassoTool); // はさみの自由曲線
      addTool(RectangleROIThresholdTool); // しきい値塗り
      addTool(CrossPointTool); // 3D ポイント（指した点を全 2D タイルに示す）
      addTool(RoiRangeTool); // ROI の範囲選択（左ドラッグを占有）
      addTool(WandTool); // Wand（対話型リージョングロー: 2D/3D 輝度 flood, ダイアログ駆動）
      addTool(LevelSetTool); // Level Sets（対話型・Fast Marching。L1 時点、fw/level-sets-design.md）
      // MPR（VolumeViewport）: 連動十字線・ボリュームスライス送り。
      addTool(CrosshairsTool);
      addTool(StackScrollTool);
      // 3D Viewer（VOLUME_3D）: アークボール回転（VR/MIP/Cinematic 共通の視点操作）＋向きギズモ。
      addTool(TrackballRotateTool);
      addTool(OrientationMarkerTool);
      // セグメンテーション: backend 幾何から imagePlaneModule を供給（labelmap 生成の画素プリロード撤廃）。
      registerSegMetadataProvider();
      // ThickSlab（デジタルスライス厚）: graphy-thickslab: スキームの合成スライスローダ＋メタデータ委譲。
      registerThickSlabLoader();
      registerReformatLoader();
      // プラグインが作った値ボリュームを表示する合成ローダ（H31/H32）。
      registerPluginVolumeLoader();
      // XA/XRF の空間校正: PixelSpacing / ImagerPixelSpacing / SID・SOD から mm/px を解決して
      // imagePlaneModule へ注入する。未校正なら spacing を落として px 表示に戻す
      // （fw/angio-design.md §7）。
      registerXaCalibrationProvider();
      registerManualSpacingProvider();
      registerLoaderSpacing(loaderSpacingFor);
      // DSA（サブトラクション）: graphy-dsa: スキームの合成ローダ＋メタデータ委譲
      // （modalityLUT 恒等・差分用 VOI）。fw/angio-design.md §6。
      registerDsaLoader();
      // 診断: Brush 無言停止時に Console で `__graphySegDebug()` を実行して状態を出力。
      installSegDebug();
      // マスク（labelmap）の既定スタイル（アウトライン幅・塗り不透明度）。Cornerstone 既定は
      // outlineWidth:3 / fillAlpha:0.5。ここでは初期既定（1 / 0.5）を適用し、環境設定
      // （viewer.maskOutlineWidth / viewer.maskFillOpacity）読込後に applyGlobalLabelmapStyle で上書きする。
      applyGlobalLabelmapStyle({ outlineWidth: 1, fillAlpha: 0.5 });
    })();
  }
  return initPromise;
}
