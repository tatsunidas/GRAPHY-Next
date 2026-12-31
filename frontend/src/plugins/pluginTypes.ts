/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// プラグイン契約の型定義。設計は fw/plugin-architecture.md を参照。
// フロント面と /api/plugins の契約は standalone / web 両モード共通。
import type { ViewerActions } from "../viewer2d/Viewer2DToolbar";
import type { PluginStoreDoc, PluginStoreSaveResult } from "./pluginStore";
import type { PluginWindowHandle, PluginWindowOptions } from "./pluginWindowApi";
import type { PluginAnalysisInput } from "../report/analysisResults";
import type {
  PluginValueVolume,
  PluginViewportHandle,
  PluginViewportOptions,
  PluginVolumeViewHandle,
  PluginVolumeViewMode,
} from "./pluginViewportApi";
import type { PluginMaskInput, PluginMeshMeasurement, PluginMeshOptions } from "./pluginMeshApi";
import type { PluginLabelInput, PluginLabelMeasurement, PluginLabelStatsOptions } from "./pluginLabelStatsApi";
import type {
  PluginDoseVolume,
  PluginGammaResult,
  PluginGammaSpec,
  PluginRtDoseReadResult,
  PluginRtDoseRef,
  PluginRtDoseSummary,
} from "./pluginRtDoseApi";
import type { PluginRoiTableRequest } from "./pluginRoiTableApi";
import type { RoiCompareInput, RoiCompareResult } from "../viewer/roiCompare";
import type { SeriesRoiRow } from "../viewer/roiSeriesTable";
export type { PluginDoseGrid, PluginGammaSummary, PluginGammaVolume } from "./pluginRtDoseApi";
export type { PluginDoseVolume, PluginGammaResult, PluginGammaSpec, PluginRtDoseReadResult, PluginRtDoseRef, PluginRtDoseSummary };
export type { RoiCompareMetric, RoiCompareReason } from "../viewer/roiCompare";
export type { SeriesRoi, SeriesRoiReason, SeriesRoiSet } from "../viewer/roiSeriesTable";
export type { PluginRoiTableRequest, RoiCompareInput, RoiCompareResult, SeriesRoiRow };
import type {
  PluginCenterlineGraph,
  PluginCenterlineOptions,
  PluginCurveFrame,
  PluginCurveFrameOptions,
} from "./pluginCenterlineApi";
import type { CrossSectionOptions, CrossSectionResult, OrientResult } from "./pluginVesselMeasureApi";
import type { Vec3 } from "../viewer/reslice";
import type { PluginCurvedMprResult, PluginCurvedMprSpec } from "./pluginCurvedMprApi";
import type { PluginViewer3dResult, PluginViewer3dSpec } from "./pluginViewer3dApi";
import type { PluginSurfaceValuesResult, PluginSurfaceValuesSpec } from "./pluginSurfaceValuesApi";
import type { PluginLinesResult, PluginLinesSpec } from "./pluginLinesApi";
import type { PluginRoi3d } from "../viewer/roiRead3d";
export type { PluginRoi3d };
import type { PluginSeriesPanelHandle, PluginSeriesPanelOptions } from "./pluginSeriesPanelApi";
import type { PluginSegmentMask } from "../viewer/segmentMask";
export type { PluginSegment, PluginSegmentMask, PluginSegmentSlice } from "../viewer/segmentMask";
import type { ViewerDerivedSeriesRequest, ViewerDerivedSeriesResult, ViewerOverlay, ViewerPixelDataOptions, ViewerRoiMeasurements, ViewerTarget, ViewerAngioReportRequest, ViewerPresentationStateRequest, ViewerTilePixelData, ViewerTileSpatialCalibration, ViewerTileXaState, ViewerTileXaCine, ViewerTileXaGeometry, ViewerTileRoi, ViewerTileSegment, ViewerTileViewState, ViewerSrMeasurementGroup, ViewerSrRequest, ViewerPdfDocumentRequest, ViewerSrResult, ViewerLabelVolume, ViewerLabelVolumeResult } from "../viewer/viewerCommands";

export type { PluginStoreDoc, PluginStoreSaveResult };

import type {
  RegisterVesselModelResult,
  VesselAnalysisResult,
  VesselModel,
  VesselModelInput,
  XaVesselAnalysisInput,
  XaVesselModelSummary,
} from "./pluginVesselApi";

export type { PluginWindowHandle, PluginWindowOptions } from "./pluginWindowApi";
export type {
  PluginValueVolume,
  PluginViewportHandle,
  PluginViewportOptions,
  PluginVolumeViewHandle,
  PluginVolumeViewMode,
} from "./pluginViewportApi";
export type { PluginMaskInput, PluginMeshMeasurement, PluginMeshOptions } from "./pluginMeshApi";
export type { PluginLabelInput, PluginLabelMeasurement, PluginLabelSliceMeasurement, PluginLabelStatsOptions, PluginValueStats } from "./pluginLabelStatsApi";
export type { CrossSectionFrame, CrossSectionOptions, CrossSectionResult, OrientResult, OrientedSegment } from "./pluginVesselMeasureApi";
export type {
  PluginCenterlineBranch,
  PluginCenterlineGraph,
  PluginCenterlineNode,
  PluginCenterlineOptions,
  PluginCurveFrame,
  PluginCurveFrameOptions,
} from "./pluginCenterlineApi";
export type {
  XaVesselAnalysis,
  XaVesselAnalysisInput,
  XaVesselAnalysisPoint,
  XaVesselCalibration,
  XaVesselModel,
  CtVesselModel,
  CtVesselProvenance,
  VesselModel,
  VesselModelInput,
  XaVesselModelSummary,
  XaVesselProvenance,
  XaVesselSegment,
  VesselAnalysisResult,
  RegisterVesselModelResult,
  XaVesselModelInput,
} from "./pluginVesselApi";
export type { PluginSeriesPanelHandle, PluginSeriesPanelOptions } from "./pluginSeriesPanelApi";
export type { AiGenerationOptions, AiGenerationOutcome } from "./pluginAiApi";
export type { PluginSaveFileOptions } from "./pluginFileApi";
export type { PluginRenderPdfRequest } from "./pluginPdfApi";

export type {
  ViewerDerivedSeriesRequest,
  ViewerDerivedSeriesResult,
  ViewerOverlay,
  ViewerPixelDataOptions,
  ViewerRoiMeasurements,
  ViewerTarget,
  ViewerTilePixelData,
  ViewerTileRoi,
  ViewerTileSegment,
  ViewerTileViewState,
  ViewerSrMeasurementGroup,
  ViewerSrRequest,
  ViewerPdfDocumentRequest,
  ViewerSrResult,
};

/**
 * プラグインを組み込む先（UI サーフェス）。fw/plugin-architecture.md §2.1。
 *
 * <p>`viewer2d.menu.analysis` は **2D ビューアの「解析」メニュー**に出す
 * （`viewer2d.menu` ＝「プラグイン」メニューとは別）。本体の解析機能と並ぶ位置に出るため、
 * **プラグイン由来であることの表示が必須**（区切り線 ＋ 印。`fw/subtraction-design.md` §15.8）。
 * host の中身は `viewer2d.menu` と完全に同一で、違うのは出る場所だけである。
 *
 * <p>`viewer2d.xa3d` は、本体の 3D QCA ダイアログ（H63・0.3.7 以降）の中に出す面だった。3D QCA はプラグインへ移ったので
 * **本体はこの面をどこにも出さない**。宣言しても害は無い（読み込めるが現れない）。型は旧プラグインの宣言を読めるよう残している。
 */
import type { AiGenerationOptions, AiGenerationOutcome } from "./pluginAiApi";
import type { ComputeRunJobOptions, ComputeRunOutcome, ComputeEndpointStatus, ComputeReleaseOutcome } from "./pluginComputeApi";
export type { ComputeEndpointStatus, ComputeJobInput, ComputeOutputFile, ComputeReleaseOutcome, ComputeRunJobOptions, ComputeRunOutcome } from "./pluginComputeApi";
import type { PickSeriesOptions, PickedSeries } from "./pluginSeriesPickApi";
export type { PickSeriesOptions, PickedSeries } from "./pluginSeriesPickApi";
import type { ComputeBatchOptions, ComputeBatchOutcome, ComputeJobSummary, ComputeRunBatchOptions } from "./pluginComputeBatchApi";
export type {
  ComputeBatchCounts, ComputeBatchItemInput, ComputeBatchItemOutcome, ComputeBatchOptions, ComputeBatchOutcome, ComputeBatchRefused,
  ComputeJobSummary, ComputeRunBatchOptions,
} from "./pluginComputeBatchApi";
import type { StorageEnsureOutcome, StorageEnsureRequest, StorageStatus } from "./pluginStorageApi";
import type {
  PluginNetDownloadOutcome,
  PluginNetDownloadRequest,
  PluginNetImportOutcome,
  PluginNetJobOptions,
  PluginNetRequest,
  PluginNetResponse,
  PluginSecretStatus,
  PluginStudyPresence,
  PluginSeriesPresence,
} from "./pluginNetApi";
export type { StorageEnsureOutcome, StorageEnsureRequest, StorageStatus };
import type { CachePutOutcome, PluginCache, PluginCacheCheckpoint } from "./pluginCacheApi";
export type { CachePutOutcome, PluginCache, PluginCacheCheckpoint };
import type { PickDirectoryResult, PluginSaveArtifactOptions, PluginSaveFileOptions } from "./pluginFileApi";
export type { PickDirectoryResult, PluginSaveArtifactOptions };
import type { SaveFileResult, RenderPdfResult } from "../desktopBridge";
import type { PluginRenderPdfRequest } from "./pluginPdfApi";
import type {
  PickFilesResult,
  PluginJobOptions,
  PluginJobOutcome,
  PluginPatient,
  PluginPickFilesOptions,
  PluginVideoEntry,
  PluginVideoListQuery,
} from "./pluginCommonApi";
export type {
  PickFilesResult,
  PluginJobOptions,
  PluginJobOutcome,
  PluginPatient,
  PluginPickFilesOptions,
  PluginVideoEntry,
  PluginVideoListQuery,
};
import type {
  PluginFrameValues,
  PluginFrameValuesRead,
  PluginFrameValuesSeries,
  PluginBatchConsentRequest,
  PluginBatchConsentResult,
  PluginDerivedVideoOutcome,
  PluginDerivedVideoRequest,
  PluginDerivedVideoResult,
  PluginDicomImportOutcome,
  PluginVideoConsentIssue,
  PluginVideoConsentItem,
  PluginVideoConsentRequest,
  PluginVideoConsentResult,
  PluginVideoImportOutcome,
  PluginVideoImportRequest,
  PluginVideoImportResult,
  PluginVideoPatient,
  PluginVideoProbe,
} from "./pluginVideoApi";
export type {
  PluginFrameValues,
  PluginFrameValuesRead,
  PluginFrameValuesSeries,
  PluginBatchConsentRequest,
  PluginBatchConsentResult,
  PluginDerivedVideoOutcome,
  PluginDerivedVideoRequest,
  PluginDerivedVideoResult,
  PluginDicomImportOutcome,
  PluginVideoConsentIssue,
  PluginVideoConsentItem,
  PluginVideoConsentRequest,
  PluginVideoConsentResult,
  PluginVideoImportOutcome,
  PluginVideoImportRequest,
  PluginVideoImportResult,
  PluginVideoPatient,
  PluginVideoProbe,
};

export type PluginSurface =
  | "viewer2d.menu"
  | "viewer2d.menu.analysis"
  | "viewer2d.toolbar"
  | "viewer2d.xa3d"
  | "mainscreen.menu";

/** 2D ビューア系サーフェス（host の形が同じもの）。 */
export type Viewer2DSurface = "viewer2d.menu" | "viewer2d.menu.analysis" | "viewer2d.toolbar" | "viewer2d.xa3d";

/**
 * メニューでの束ね先（`plugin.json` の `category`）。backend は本体が知っている値だけを配る
 * （`PluginManifest.KNOWN_CATEGORIES`）。`"ai"` は 2D ビューアの「解析 ＞ AI ▸」にまとめる。
 */
export type PluginCategory = "ai";

/** backend の GET /api/plugins が返すマニフェスト 1 件。 */
export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  /** 申告されたモデル（本体の台帳の元）。 */
  models?: { id: string; name: string; version: string; capabilities?: string[] }[];
  /** フロント面（UI バンドル）。UI を持たない純計算プラグインでは省略可。 */
  frontend?: {
    /** ES モジュールの配信 URL（例 /api/plugins/{id}/ui.js）。相対なら apiBase を前置。 */
    bundleUrl: string;
    /** 出す先のサーフェス。 */
    contributes: PluginSurface[];
  };
  /** バックエンド面（Java 実装）。UI 完結プラグインでは省略可。 */
  backend?: {
    entrypoint: string;
    permissions?: string[];
  };
  /**
   * 要求権限（`plugin.json` の `permissions`）。JAR の有無に関わらず常に入る。
   *
   * <p>大半は宣言のみだが、**`ai-egress` は実行時に強制される**
   * （`pluginAiApi.ts`。患者画像を外部へ出す操作なので、宣言していないプラグインには
   * ホスト API を渡さない）。
   */
  permissions?: string[];
  /** メニューでの束ね先。未指定は今までどおり宣言したサーフェスに平置き。 */
  category?: PluginCategory;
  /**
   * AI アシスタントに渡すツール（`plugin.json` の `aiTools`。backend が検査・組み直した後の形）。
   * `permissions` に `ai-tools` が無い、または `effect` が `read` / `display` / `write` 以外のものは backend が落とすので、ここには来ない。
   */
  aiTools?: PluginAiToolSpec[];
  /** H80: 他のプラグインから呼ばれるサービス（`plugin.json` の `services`。backend が検査・組み直した後の形）。 */
  services?: PluginServiceSpec[];
  /** H80: サービスを呼んでよいプラグインの id。呼ばれる側が許可を決める。 */
  callableBy?: string[];
  /** H80: 呼ぶ側が必要とする能力の契約の範囲（例 `{"segmentation.organs": ">=1.0 <2.0"}`）。`plugin-call` 権限が要る。 */
  requires?: Record<string, string>;
  /** H80: 他のプラグインの版の範囲（`engines.plugins`）。呼ぶ前の照合にも使う。 */
  enginesPlugins?: Record<string, string>;
  /**
   * 外部との通信先（`plugin.json` の `network`。backend が検査・組み直した後の形）。`permissions` に `network` が無い・
   * 通るホストが 1 つも無い宣言は backend が落とすので、ここには来ない。本体はここに無いホストへ通信を代行しない。
   */
  network?: PluginNetworkSpec;
}

/** `plugin.json` の `services[]` の 1 件（検査済み）。 */
export interface PluginServiceSpec {
  name: string;
  /** 能力名（例 `segmentation.organs`）。呼ぶ側は能力名で頼み、答える提供側は問わない。 */
  capability: string;
  /** その能力の契約の版 `MAJOR.MINOR`。同じ MAJOR の中は追加のみ。 */
  contract: string;
  description: string;
  effect: "read" | "display" | "write";
  parameters: Record<string, unknown>;
  /** 1 回の実行待ち（秒、5〜3600）。省略時は 30 秒。 */
  timeoutSec?: number;
}

/** `plugin.json` の `network`（検査済み）。 */
export interface PluginNetworkSpec {
  /** 通信先のホスト名（完全一致）。 */
  hosts: string[];
  /** 秘密（API キー）を送ってよい相手。`scheme` は `basic`（値は `user:key`）か `bearer`。 */
  secrets?: { name: string; host: string; scheme: "basic" | "bearer" }[];
}

/** `plugin.json` の `aiTools[]` の 1 件（検査済み）。引数は number | integer | string(maxLength | enum) の閉じた形。 */
export interface PluginAiToolSpec {
  name: string;
  description: string;
  effect: "read" | "display" | "write";
  parameters: Record<string, unknown>;
  /** 1 回の実行待ち（秒、5〜900）。省略時は 30 秒。backend が範囲を検査する。 */
  timeoutSec?: number;
}

interface PluginHostBase {
  pluginId: string;
  /**
   * H50: 本体の REST の基点（例 `http://localhost:8080`。同じ origin なら空文字）。
   * `ViewerTarget.apiBase` と同じ値。**メイン画面の host からも** `/api/instances/{sop}/rendered` などを
   * 組み立てられる（2D ビューアを開かずに取り込んだ動画を扱うため）。
   */
  apiBase: string;
  /** i18n 取得関数（プラグイン UI がホスト言語に追従できるよう渡す）。 */
  t: (key: string) => string;
  /**
   * いまの表示言語（`"ja"` / `"en"`）。**プラグインが自前の文言を持つ場合の言語判定に使う**
   * （`t()` は本体のキーしか引けない）。
   *
   * <p>**値は活性化した時点のもの**。プラグインの UI は本体の React ツリーの外にあるため、
   * 途中で言語を切り替えても自動では追従しない（切り替えたらプラグインを開き直す）。
   */
  locale: string;
  /** ユーザーへの簡易通知。 */
  notify: (message: string) => void;
  /** backend 面の実行: POST /api/plugins/{id}/run。 */
  runBackend: (payload?: unknown) => Promise<unknown>;
  /**
   * シリーズの中の RT Dose の一覧（古い本体には無い）。
   */
  listRtDoses: (ref: PluginRtDoseRef) => Promise<PluginRtDoseSummary[]>;
  /**
   * RT Dose を患者座標の格子として読む。`sopInstanceUid` 省略は先頭。
   * 読めない線量は `{ ok: false, reason }`（`rtdose.scaling` など）。
   */
  loadRtDose: (ref: PluginRtDoseRef, sopInstanceUid?: string) => Promise<PluginRtDoseReadResult>;
  /**
   * ガンマ解析。要約と、参照の格子のボクセルごとのガンマ値を返す（別スレッドで計算する）。
   * 許容値・正規化・探索の条件は**必ず渡す**（既定値は無い）。`onProgress` は参照のスライスごとに 0〜1。
   * `signal` で中止すると `gamma.aborted`。座標系（FrameOfReference）や単位が違う・指定が足りないときは `{ ok: false, reason }`。
   */
  computeGamma: (
    spec: PluginGammaSpec,
    onProgress?: (fraction: number) => void,
    signal?: AbortSignal,
  ) => Promise<PluginGammaResult>;
  /**
   * 2 つの ROI の平均値から、差・比・Weber／Michelson コントラストを出す。
   * 出せない指標は `value: null` と理由（参照の平均が 0 なら `reference-zero`）。
   */
  compareRoiValues: (target: RoiCompareInput | null, reference: RoiCompareInput | null) => RoiCompareResult;
  /**
   * 同じ ROI の組（患者座標 mm）を複数のシリーズに当て、シリーズ×ROI の 1 行ずつを返す。
   * 値を作れない行は `stats: null` と理由（座標系が違えば `frame-of-reference`）。
   * ROI の指定が誤っているときは例外。
   */
  measureRoisAcrossSeries: (
    request: PluginRoiTableRequest,
    onProgress?: (done: number, total: number) => void,
  ) => Promise<SeriesRoiRow[]>;
  /**
   * **元シリーズと違う格子のボリュームを派生シリーズとして保存する。** 確率マップは `parametricMap` を指定すると実数のまま残る。
   * **本体が必ず確認ダイアログを出す**（抑止不可）。拒否されると `{ ok: false, cancelled: true }`。
   * 直交しない向き・正でない間隔・長さの合わない `data` は断る。PT は参照シリーズに定量の属性（Units・体重・放射性医薬品）が無ければ断る。
   * 古い本体ではこのメンバが無い（`typeof host.saveVolumeSeries === "function"` で調べること）。
   */
  saveVolumeSeries: (request: PluginVolumeSeriesRequest) => Promise<PluginVolumeSeriesResult>;
  /**
   * **枠・矢印・文字を表示状態（DICOM GSPS）として保存する。** `sopInstanceUid` は参照シリーズの画像だけ。
   * **本体が必ず確認ダイアログを出す**（抑止不可）。古い本体ではこのメンバが無い。
   */
  saveAnnotationState: (request: PluginAnnotationStateRequest) => Promise<PluginAnnotationStateResult>;
  /**
   * 外部 AI への画像送信（H40）。実装は `pluginAiApi.tsx`。
   *
   * <p>⚠ **患者の画素をこの PC の外へ出す API である。** 呼ぶには
   * `plugin.json` の `permissions` に `"ai-egress"` の宣言が要り（未宣言なら
   * `permission-denied` で弾かれる）、この PC の外の宛先へ送る前に**送る画像と指示を見せた
   * 確認の窓**が本体側で出る。付帯情報（撮影場所などのメタデータ）は本体が落とす。送れる形式は PNG と JPEG。
   *
   * <p>例外は投げない。`{ok:false, error}` で返る。`error:"canceled"` は
   * ユーザーが送信を取り消しただけなので、**エラーとして表示しないこと**。
   *
   * <p>デスクトップ専用（web モードは `desktop-only`）。
   */
  ai: {
    generate: (req: Omit<AiGenerationOptions, "manifest">) => Promise<AiGenerationOutcome>;
  };
  /**
   * HTML を PDF のバイト列にする（**0.6.7 以降**）。実装は `pluginPdfApi.ts`。保存はしない（`file.saveAs` へ渡す）。
   *
   * <p>表示しない窓で描き、**JavaScript は動かず、外部への通信（http(s)・file）は全部止める**。画像は `data:` で埋め込む。
   * 入力の HTML は 8 MB まで。同時に走るのは 1 件。例外は投げない（`{ok:false, error}`）。
   * エラー: `bad-request` / `too-large` / `timeout` / `render-failed` / `desktop-only`（web は使えない）。
   */
  renderPdf: (req: PluginRenderPdfRequest) => Promise<RenderPdfResult>;
  /**
   * 名前を付けて保存（H41）。実装は `pluginFileApi.ts`。
   *
   * <p>OS の保存ダイアログを出すので、**同名ファイルの上書き確認は OS が行う**。
   * `{ok:false, canceled:true}` は取り消しであって失敗ではない。
   */
  file: {
    saveAs: (opts: PluginSaveFileOptions) => Promise<SaveFileResult>;
    /**
     * H53: ジョブの成果物（JAR が一時フォルダに書き、結果の `__artifact` に入れて返したファイル）を、
     * OS の保存ダイアログで保存する。`jobId` は結果の `__artifact.jobId`。デスクトップ専用。
     */
    saveJobArtifact: (jobId: string, opts: PluginSaveArtifactOptions) => Promise<SaveFileResult>;
    /** H56: フォルダを選ばせる（デスクトップ専用）。書き込みは選んだフォルダの直下だけ。 */
    pickDirectory: (opts?: { title?: string }) => Promise<PickDirectoryResult>;
    /** H56: ジョブの成果物を選んだフォルダへ保存する（ダイアログなし・上書きしない名前）。 */
    saveJobArtifactTo: (jobId: string, opts: { dirToken: string; name: string }) => Promise<SaveFileResult>;
    /** H56: バイト列を選んだフォルダへ書く（例: 集計 CSV）。 */
    writeToDirectory: (opts: { dirToken: string; name: string; bytes: Uint8Array }) => Promise<SaveFileResult>;
    /**
     * **開くダイアログ**（H43）。OS のダイアログでファイルを選ばせ、**絶対パス**を返す。
     * フォルダは選べない。取り消しは `{ok:false, canceled:true}`（失敗ではない）。
     *
     * <p>パスはバックエンド面（JAR）へそのまま渡して読む想定。JAR は本体と同じ権限で動くので、
     * この口が新しい権限を生むことはない（選ぶのは利用者で、選ばれたものだけが返る）。
     * デスクトップ専用（web は `desktop-only`）。
     */
    pickFiles: (opts?: PluginPickFilesOptions) => Promise<PickFilesResult>;
  };
  /**
   * バックエンド面を**ジョブとして**走らせる（H45）。進み具合と取り消しがある。
   *
   * <p>JAR の `run(Map)` には、args の `__progress`（`BiConsumer<Double,String>`）と
   * `__cancelled`（`BooleanSupplier`）が入る。同期の `runBackend` から呼ばれたときは入らないので、
   * JAR は「無ければ何もしない」で書くこと。例外は投げない（`{ok:false}` で返る）。
   * standalone 専用（web は backend 面が無いので失敗が返る）。
   */
  runBackendJob: (payload?: unknown, opts?: PluginJobOptions) => Promise<PluginJobOutcome>;
  /** 院内の推論サーバー。画像を 1 回送り、点・箱やモデルの指定ごとに結果を受け取る。 */
  inference: PluginInferenceApi;
  /** 使うモデルの確認状態を、実行の前に確かめる（環境設定「AI モデル」）。 */
  models: { check: (model: PluginModelRef) => Promise<PluginModelCheckResult> };
  /** 検出・分類の結果を本体に記録する。 */
  findings: PluginFindingsApi;
  /**
   * 外部の計算機（Jupyter Server・GPU）で計算する（H59）。実装は `pluginComputeApi.ts`。
   *
   * <p>⚠ **患者由来のデータと任意のコードを外の計算機へ出す API である。** `plugin.json` の
   * `permissions` に `"remote-compute"` が要り（backend でも確かめる）、送るたびに**本体の窓**で
   * 宛先・データ・コードの全文を見せて同意を取る。データは本体が既存の匿名化で作る
   * （プラグインが渡すのはシリーズの参照だけ）。焼き込みのあるシリーズはマスクが無ければ送れない。
   *
   * <p>例外は投げない。`cancelled: true` は利用者の取り消し。デスクトップ専用。
   */
  compute: {
    runJob: (opts: ComputeRunJobOptions, jobOpts?: PluginJobOptions) => Promise<ComputeRunOutcome>;
    /** H61: 計算機の一覧と、Colab のランタイムを確保しているか（トークンや URL は出さない）。 */
    status: () => Promise<ComputeEndpointStatus[]>;
    /**
     * H61: Colab のランタイムを解放する。`ask: true` なら本体が確認を出す（文言は本体が決める）。
     * 確保していなければ `{ok:true, released:false}`。次の `runJob` が自動で確保し直す。
     */
    releaseRuntime: (endpointId: string, opts?: { ask?: boolean }) => Promise<ComputeReleaseOutcome>;
    /**
     * 同じコードを入力の組ごとに走らせる（一括）。**同意は全組で 1 回**（本体の窓が全組の行を見せる）。組が終わるたびに
     * `onItem` が届き、全部終わると返る。計算機に届かなくなると一時停止し（残りは失敗にしない）`paused: true` で返る。
     * 実行は本体の台帳が持つので、画面を閉じても計算は続く（`attach` で受け取れる）。実装は `pluginComputeBatchApi.ts`。
     */
    runBatch: (opts: ComputeRunBatchOptions, bopts?: ComputeBatchOptions) => Promise<ComputeBatchOutcome>;
    /** 自分のプラグインの計算ジョブの一覧（患者名は含まない）。 */
    listJobs: (opts?: { batchId?: string; uncollectedOnly?: boolean }) => Promise<ComputeJobSummary[]>;
    /** 画面を閉じている間に終わった組のうち、受け取っていないものを届ける（`item.markCollected()` で受け取り済みにする）。 */
    attach: (batchId: string, bopts?: ComputeBatchOptions) => Promise<ComputeBatchOutcome>;
  };
  /**
   * **保管庫の画像を手元に確保する**（H67）。Drive が正本のモード（手元は上限つきのキャッシュ）で、手元に無い画像を
   * Drive から取り寄せる。**パスは返さない**（検査・シリーズの UID を渡すだけ）。新しい権限・同意は要らない
   * （利用者自身の Drive のデータを手元へ戻すだけで、外へは出ない）。モード A でなければ何もしない（`cacheMode: false`）。
   */
  storage: {
    /**
     * 検査（`seriesUids` を渡せばそのシリーズだけ）の画像のうち、手元に無いものを取り寄せる。進み具合・取り消しは
     * `runBackendJob` と同じ（`onProgress`・`signal`）。結果は例外でなく値で返る（`error` は理由コード）。
     * 取り寄せた直後の画像は、しばらく手元から消されない。
     */
    ensureLocal: (req: StorageEnsureRequest, opts?: PluginJobOptions) => Promise<StorageEnsureOutcome>;
    /** モード・手元の使用量と上限・Drive にだけある画像の数（読み取りのみ）。 */
    status: () => Promise<StorageStatus>;
  };
  /**
   * **消えてもよい派生データの置き場**（H69）。再構成結果・特徴量・長い計算の途中経過など、作り直せるが高いものを
   * 再起動をまたいで置く。🔴 **いつでも消える**（上限・再起動・アプリの更新・利用者の操作）ので、唯一のコピーを
   * 置かないこと。永続させたいものは `saveStore`（H8）へ。新しい権限・同意は要らない（ローカルだけで外へは出ない）。
   *
   * <p>呼び出しはプラグインの id に固定され、他のプラグインの項目は見えない（誤接触の防止で、信頼境界ではない）。
   * 例外は投げず値で返す（`error`: `invalid-key`・`invalid-index`・`too-large`・`write-failed`・`desktop-only`・`network`）。
   * 鍵は 1〜256 文字（制御文字なし）。1 件の大きさに上限がある（既定 16 MiB。大きなデータは checkpoint の添字で分割する）。デスクトップ専用。
   * 全プラグインが 1 つの上限を共有するので、大量に置くと他のプラグインの項目を追い出しうる。
   */
  cache: PluginCache;
  /** 本体の DB（H44・H46・H51）。 */
  db: {
    /**
     * 患者を ID・氏名の部分一致で探す（H44）。**読み取りのみ**。空文字は全件。
     * `patientKey` は保存領域（H8）などの患者の鍵と同じもの。
     */
    searchPatients: (query: string) => Promise<PluginPatient[]>;
    /**
     * 保管庫にある**動画**を並べる（H51）。**読み取りのみ**。検査（`{ studyUid }`。例: メイン画面の
     * `selectedStudyUid`）か患者（`{ patientKey }`）で引く。新しい検査から順。動画の判定は 2D ビューアと同じ
     * （Video 系 SOP クラス、または H.264 等で包まれた US Multi-frame など）。
     */
    listVideos: (query: PluginVideoListQuery) => Promise<PluginVideoEntry[]>;
    /** H57: DICOM ファイルを保管庫へ取り込む（H55 の `dicomToken` の範囲だけ）。 */
    importDicomFiles: (req: { consentToken: string; paths: string[] }) => Promise<PluginDicomImportOutcome>;
    /**
     * DB を変えたことを知らせる（H46）。メイン画面の一覧（呼んだウィンドウ自身も含む）と、
     * 開いている他のウィンドウが読み直す。本体の書き込み API（H4b・H9 等）は自分で知らせるので、
     * これを呼ぶのはプラグインが別の経路で DB を変えたときだけ。
     */
    notifyChanged: (detail?: { studyUids?: string[]; patientId?: string }) => void;
    /**
     * **保管庫のシリーズを、本体の窓で選んでもらう**（H72）。検索・絞り込み（患者名・ID・検査日・種類）をして、
     * スタディを展開してシリーズにチェックを入れる。返すのは**選んだ順の UID だけ**（`[{studyUid, seriesUid}]`）で、
     * 患者名・記述は窓には出るがプラグインには渡らない。取り消し（Esc）は空配列。新しい権限・同意は要らない
     * （外へ出すのは `compute.runBatch` の同意が別に聞く）。同時に出すのは 1 つで、2 件目以降は順番を待つ。
     * `modalities`（`["CT"]` など）を渡すと、その種類のシリーズだけ選べる。例外は投げない。
     */
    pickSeries: (opts?: PickSeriesOptions) => Promise<PickedSeries[]>;
  };
  /**
   * **外部の公開データの検索と取得**（次の版以降）。実装は `pluginNetApi.ts`。デスクトップ版だけ。
   *
   * <p>プラグインの画面からは外部へ通信できない（CSP）。`plugin.json` の `permissions` に `"network"`、`network.hosts` に
   * 通信先のホスト名（完全一致）を宣言すると、**本体が通信を代行する**。宣言に無い相手・https 以外・公開でないアドレスへは
   * 出ない（リダイレクト先も同じ）。最初に使うとき、本体が通信先の一覧を見せて利用者の許可を取る。GET だけ。
   * この端末の検査・患者の情報を送る用途には使えない（送れるのは URL と `Accept` だけ）。
   *
   * <p>例外は投げない。失敗は `{ok:false, error, message?}`（`cancelled: true` は利用者の取り消しで、エラーとして表示しないこと）。
   */
  net: {
    /** 検索・メタデータの取得。本文は 4 MB まで（文字列）。4xx・5xx も `ok: true` で返るので `status` を見ること。 */
    request: (req: PluginNetRequest) => Promise<PluginNetResponse>;
    /**
     * ファイルを本体の作業場所へ取得する。空き容量を先に確かめ、`expect`（大きさ・sha256・md5）を渡すと照合する
     * （合わなければ失敗にして消す）。返るのは札（`downloadId`）と、実際の大きさ・チェックサム・種類。**端末のパスは返らない**。
     * 取り込まなかったものは `discardDownload` で消すこと（放っておいても 1 時間で消える）。
     */
    download: (req: PluginNetDownloadRequest, opts?: PluginNetJobOptions) => Promise<PluginNetDownloadOutcome>;
    /**
     * 取得したもの（DICOM の 1 ファイルか、DICOM を入れた ZIP）を保管庫へ取り込む。**取り込む前に本体が確認を出す**。
     * `label`（データセット名など）は確認の窓に出る。結果に、取り込んだ検査の Study Instance UID が入る。
     * 済んだら（成功・失敗・取り消しのどれでも）取得したものは消える。
     */
    importDownload: (downloadId: string, req?: { label?: string }, opts?: PluginNetJobOptions) => Promise<PluginNetImportOutcome>;
    /** 取得したものを、取り込まずに消す。 */
    discardDownload: (downloadId: string) => Promise<void>;
  };
  /**
   * **検査が保管庫に取り込み済みかを、Study Instance UID で照会する**（次の版以降）。**読み取りのみ**。返すのは UID ごとの有無・
   * シリーズ数・画像数だけで、**患者情報は返さない**。1 回に 500 件まで。形の正しくない UID・デスクトップ版以外では空配列。
   * 「前に取り込んだデータが、今も手元にあるか」を確かめるのに使う（利用者が本体で検査を消していれば `present: false`）。
   */
  findStudies: (req: { studyInstanceUIDs: string[] }) => Promise<PluginStudyPresence[]>;
  /**
   * **シリーズが保管庫に取り込み済みかを、Series Instance UID で照会する**（次の版以降）。**読み取りのみ**。返すのは UID ごとの
   * 有無と画像数だけで、**患者情報は返さない**。1 回に 500 件まで。形の正しくない UID・デスクトップ版以外では空配列。
   * 同じ検査に後からシリーズが足されることがあるので、「自分が取り込んだ物が今もあるか」はシリーズで確かめること
   * （`net.importDownload` の `seriesInstanceUIDs` を覚えておく）。
   */
  findSeries: (req: { seriesInstanceUIDs: string[] }) => Promise<PluginSeriesPresence[]>;
  /**
   * **1 枚の画像から、指定した DICOM の属性だけを読む**（次の版以降）。**読み取りのみ**。属性はキーワード（`"SliceThickness"`）か
   * 番号（`"00180050"`・`"(0018,0050)"`）で、1 回に 64 個まで。画素は読まない。返すのはトップレベルの属性だけ
   * （心位相 `NominalPercentageOfCardiacPhase` は、機能グループの中でも値が 1 通りなら返す）。
   * **患者や施設を特定できる属性（患者の群・受診と依頼の群・検査番号・施設名・人名）、私用の属性、シーケンスは返さず**、
   * `refused` に並べる。UID か指定の形が正しくないときは例外。
   */
  readTags: (query: PluginTagQuery) => Promise<PluginTagResult>;
  /**
   * **プラグイン全体の設定を読む**（次の版以降）。患者に紐づかない JSON オブジェクト 1 つで、DB フォルダを替えても同じ。
   * プラグインを入れ直しても残る。まだ無ければ `{}`。患者ごとのデータは `loadStore` / `saveStore` を使うこと。
   */
  loadSettings: () => Promise<Record<string, unknown>>;
  /**
   * **プラグイン全体の設定を書く**（次の版以降）。オブジェクト全体を置き換える（64 KB まで）。
   * **秘密（API キーなど）・患者情報は入れないこと**（秘密は `secrets` を使う）。例外は投げない。
   */
  saveSettings: (value: Record<string, unknown>) => Promise<{ ok: boolean; error?: string }>;
  /**
   * **秘密（API キーなど）**（次の版以降）。デスクトップ版だけ。OS の保護領域に保存し、**値は読み戻せない**
   * （`has` で有無だけ分かる）。使うときは `net.request` / `net.download` の `secret` に名前を渡すと、`plugin.json` の
   * `network.secrets` に宣言した相手のホストへの要求にだけ、本体が値を付ける。宣言していない名前は保存できない。
   */
  secrets: {
    set: (name: string, value: string) => Promise<{ ok: boolean; persisted: boolean; error?: string }>;
    has: (name: string) => Promise<PluginSecretStatus>;
    delete: (name: string) => Promise<boolean>;
  };
  /**
   * **動画の取り込み**（H47〜H49）。standalone 専用（web は 501）。
   *
   * <p>🔴 **DICOM はプラグインに書かせない**（H4b / H9 と同じ）。変換・DICOM・UID・患者属性・出所は本体が書き、
   * 保管庫へ書く前に本体が**必ず**確認ダイアログを出す。流れ:
   * `probe`（重複の確認）→ `requestImportConsent`（ダイアログ 1 回）→ 1 本ずつ `importAsDicom`。
   * 札はダイアログで見せた**患者・ファイル・書くもの**の範囲でしか使えない。
   */
  /**
   * 顕微鏡の取り込み（H68）。プラグインが自分のジョブ（H45）で一時フォルダ
   * `<java.io.tmpdir>/graphy-plugin-microscopy/<プラグイン ID>/` に書いた画素（Raw）を、チャネルごとに
   * Confocal Microscopy Image（32 ビット・規格外、fw/microscopy-cfm.md）として取り込む。**毎回、本体が確認画面を出す**。
   * デスクトップ専用（web では `error: "desktop-only"`）。
   */
  microscopy: {
    importVolume: (req: PluginMicroscopyImportRequest, opts?: PluginJobOptions) => Promise<PluginMicroscopyImportOutcome>;
  };
  /**
   * NIfTI の受け渡し（H78・H79〔仮〕・**0.5.0 より後の版**）。研究用の画像形式（ECAT7・Interfile・AFNI・MINC・BIDS など）の読み書きは
   * プラグインの JAR に置き、本体は NIfTI を「作る」「取り込む」口だけを開ける（幾何〔LPS↔RAS〕は本体の 2 か所に閉じ込める）。
   * ファイルの受け渡しは一時フォルダ `<java.io.tmpdir>/graphy-plugin-nifti/<プラグイン ID>/` の下だけ。デスクトップ専用
   * （web では `error: "desktop-only"`）。
   */
  nifti: {
    /**
     * H78: 1 シリーズを NIfTI-1（.nii.gz・float32・患者情報なし）にして、そのプラグインの一時フォルダへ置き、パスを返す。
     * 匿名化の出力から作るので、本体の「NIfTI で書き出し」と同じ規則で断られることがある（`error` は理由コード:
     * `volume-sheared`〔チルト〕・`nifti-uneven-phases`・`nifti-ambiguous-phases`・`nifti-mosaic` など）。
     * 使い終わったら {@link release}（忘れた分は 2 時間後に本体が掃除する）。確認画面は出ない。
     */
    exportSeries: (req: PluginNiftiExportRequest) => Promise<PluginNiftiExportOutcome>;
    /** H78: {@link exportSeries} で渡したファイル（そのプラグインの一時フォルダの下だけ）を消す。 */
    release: (path: string) => Promise<{ ok: boolean; error?: string }>;
    /**
     * H79: プラグインの JAR が作った NIfTI を、本体が DICOM にして取り込む。**毎回、本体が確認画面を出す**（消せない。
     * 向きが NIfTI に無く本体が合成するときは、その警告も出る）。`path`・`sidecar` はそのプラグインの一時フォルダの下の
     * ファイルだけ（本体が確かめ、取り込んだら消す）。やめたときは `cancelled`。
     */
    importVolume: (req: PluginNiftiImportRequest, opts?: PluginJobOptions) => Promise<PluginNiftiImportOutcome>;
  };
  /**
   * 他のプラグインのサービスを呼ぶ（H80）。呼ぶ側に `plugin-call` 権限、呼ばれる側に `services[]` と `callableBy`、
   * 呼ぶ側の `requires` に能力の契約の範囲が要る（どれが欠けても呼ばれない）。呼び出し元の id は本体が固定する。
   * 連鎖は 2 段まで・同じプラグインが連鎖に 2 度出ると拒否。呼ぶ前に本体が確認を出す（既定は［取り消し］）。
   * 画像を外部へ送る同意は、実際に送る側の `compute.runJob` が別に出す。例外は投げない。
   */
  plugins: {
    /** 呼べる提供側の一覧（自分の `requires` の能力に限る）。版・契約・互換の可否つき。 */
    listServices: (filter?: { capability?: string }) => Promise<PluginServiceListing[]>;
    callService: (pluginId: string, service: string, args?: Record<string, unknown>, opts?: PluginCallOptions) => Promise<PluginCallOutcome>;
  };
  video: {
    /** H47: 諸元・指紋（SHA-256）・既に取り込み済みか。本体の ffmpeg で調べる（ffprobe 不要）。 */
    probe: (path: string) => Promise<PluginVideoProbe>;
    /** H48（前半）: 本体の確認ダイアログを出し、同意の札を返す。取り消しは `cancelled`。 */
    requestImportConsent: (req: PluginVideoConsentRequest) => Promise<PluginVideoConsentResult>;
    /**
     * H48（後半）: 1 本取り込む（ジョブ。進み具合・取り消しあり）。同じ動画（同じ SHA-256）が既にあれば
     * 書かずに `duplicate: true`。`frameValues` を渡すと「フレームごとの値」の SR も書く（長さが動画の
     * フレーム数と違えば SR だけ書かず `frameValuesError`）。成功すると一覧の読み直しを本体が知らせる。
     */
    importAsDicom: (req: PluginVideoImportRequest, opts?: PluginJobOptions) => Promise<PluginVideoImportOutcome>;
    /** H49: その動画に、このプラグインが書いた「フレームごとの値」を読む。無ければ null。 */
    readFrameValues: (sopInstanceUid: string) => Promise<PluginFrameValuesRead | null>;
    /**
     * H54: プラグインが作った MP4（H53 の成果物）を、元の動画から派生したシリーズとして本体が DICOM に書く。
     * `target: "db"` は保管庫へ（本体の確認ダイアログを必ず出す）、`"file"` は .dcm の成果物（`file.saveJobArtifact` で保存）。
     */
    saveDerivedVideo: (req: PluginDerivedVideoRequest, opts?: PluginJobOptions) => Promise<PluginDerivedVideoOutcome>;
    /**
     * H55: バッチを始める前に本体の確認ダイアログを 1 回だけ出し、取り込み（H48）・DICOM の取り込み（H57）・
     * 派生シリーズの保存（H54）の札をまとめて返す。
     */
    requestBatchConsent: (req: PluginBatchConsentRequest) => Promise<PluginBatchConsentResult>;
  };
}

/** 2D Viewer 系プラグイン（viewer2d.menu / viewer2d.toolbar）に渡すコンテキスト。 */
/** 読み出すシリーズの指定（H10 / H21）。`studyUid` 省略時は開いているタイルから解決する。 */
export interface PluginSeriesRef {
  seriesUid: string;
  studyUid?: string;
  /**
   * H42（`readXaSeries` / `readXaSeriesFrame`）だけが見る。読むインスタンス（XA の「ショット」）。省略は先頭のショット。
   * 指した SOP がシリーズに無ければ null（先頭に替えない）。一覧は `readXaSeries` の `shots`。古い本体は無視する。
   */
  sopInstanceUid?: string;
  /** 多次元シリーズのチャンネル / 時相（既定 0）。 */
  c?: number;
  t?: number;
}

/** ボリュームの格子（リサンプル先の指定にも使う）。 */
export interface PluginVolumeGrid {
  /** [nx, ny, nz] = [columns, rows, slices]。 */
  dims: [number, number, number];
  /** 各軸の実効間隔 [mm]。 */
  spacing: [number, number, number];
  /** index (i,j,k,1) → 患者 LPS mm。row-major 4×4（16 要素）。 */
  indexToWorld: number[];
  /** その逆行列。 */
  worldToIndex: number[];
}

/** `projectPoints`（H82）が返す 1 点。 */
export interface PluginProjectedPoint {
  /** 写した先の患者 LPS（mm）。変換が点を返せなければ NaN（**0 や端へ丸めない**）。 */
  lps: [number, number, number];
  /**
   * `target` 格子（ボクセル中心の外側 0.5 まで＝ボクセルの外縁）の外か。`target` を渡さなかったときは判定しないので省略する
   * （`false` の「内側」と区別するため）。座標が NaN のときは `true`。
   */
  outOfFov?: boolean;
}

/** H10 が返すボリューム。値は**校正済みモダリティ値**（HU / Bq/mL / SUV）。 */
export interface PluginVolume extends PluginVolumeGrid {
  /** z-major のフラット配列（長さ = nx·ny·nz）。 */
  data: Float32Array;
  /** 先頭ボクセルの ImagePositionPatient。 */
  ipp: [number, number, number];
  /** ImageOrientationPatient（6 要素）。 */
  iop: number[];
  /** スライスが 1 進むときの移動ベクトル（法線 × 間隔ではなく実測の IPP 差）。`loadVolume` は等間隔のシリーズにしか返さないので、全スライスで同じ。 */
  sliceStep: [number, number, number];
  frameOfReferenceUid: string | null;
  modality: string;
  /** 値の単位（`HU` / `Bq/ml` / `SUV` 等。分からなければ空文字＝**捏造しない**）。 */
  unit: string;
  /** DICOM SliceThickness（**スライス間隔とは別物**）。 */
  sliceThickness: number | null;
  seriesUid: string;
  studyUid: string;
}

/** 患者座標（LPS mm）の平面。`rowDir` は出力の列が進む向き（`normal` に直交）。省略は本体が決める。 */
export interface PluginResliceSpec {
  source: PluginSeriesRef;
  /** `origin` が出力の中心。 */
  plane: { origin: [number, number, number]; normal: [number, number, number]; rowDir?: [number, number, number] };
  /** 視野 [mm]（rowDir 方向の幅, その直交方向の高さ）。 */
  fovMm: [number, number];
  /** 出力の画素間隔 [mm]。省略は元の面内画素間隔の小さいほう。 */
  pixelSpacingMm?: number;
  /** 省略は 1 枚・SLICECUT（平面そのもの）。`MODE` は値を整数に丸めて数える。 */
  slab?: { numSlices: number; thicknessMm: number; gapMm: number; mode: "SLICECUT" | "MEAN" | "MAX" | "MIN" | "MEDIAN" | "MODE" };
  /** 省略は linear。 */
  interpolation?: "linear" | "nearest";
}

export interface PluginOpenResliceResult {
  ok: boolean;
  error?: string;
}

export interface PluginResliceSaveRequest extends PluginResliceSpec {
  seriesDescription?: string;
  /** 元の画像の外（NaN）を埋める値。出力に NaN があるのに指定が無ければ拒否する。単位はモダリティ値。 */
  background?: number;
}

/** 患者座標 LPS（mm）の点。 */
export type PluginLpsPoint = [number, number, number];
/** 平面。`normal` の向きが符号つき距離の正の側。`rowDir` は面内の行方向（`normal` に直交）。 */
export interface PluginLpsPlane {
  origin: PluginLpsPoint;
  normal: PluginLpsPoint;
  rowDir?: PluginLpsPoint;
}
export interface PluginLpsCurve {
  points: PluginLpsPoint[];
  closed: boolean;
  interpolation: "linear" | "catmullRom";
}
/** `angle` は利用者が測った角（3 点の折れ線。2 点目が頂点）。提案はできない。 */
export type PluginGeometryKind = "point" | "plane" | "curve" | "contour" | "angle";

/** 本体が持つ患者座標の形 1 件。`measurements` は読むたびに本体が計算する。 */
export interface PluginPatientGeometry {
  id: string;
  kind: PluginGeometryKind;
  label: string | null;
  /** どの座標系の値か。`frameOfReferenceUid` が違うものどうしは計測しないこと。 */
  space: { frameOfReferenceUid: string | null; studyUid: string; seriesUid: string; c?: number; t?: number };
  point?: PluginLpsPoint;
  plane?: PluginLpsPlane;
  curve?: PluginLpsCurve;
  drawnOn?: { center: PluginLpsPoint; normal: PluginLpsPoint; rowDir: PluginLpsPoint; colDir: PluginLpsPoint };
  provenance: { source: "user" } | { source: "plugin"; pluginId: string; pluginVersion: string; createdAt: string };
  review: "user" | "proposed" | "accepted" | "edited";
  pluginKey?: string;
  measurements: PluginGeometryMeasurements;
}

export interface PluginGeometryMeasurements {
  lengthMm?: number;
  angleDeg?: number;
  areaMm2?: number;
  planarityRmsMm?: number;
  contour?: {
    areaMm2: number | null;
    perimeterMm: number;
    maxDiameterMm: number;
    minWidthMm: number;
    areaDiameterMm: number | null;
    perimeterDiameterMm: number;
    minWidthToMaxRatio: number;
    selfIntersecting: boolean;
  };
}

export interface PluginGeometryProposal {
  kind: PluginGeometryKind;
  label?: string;
  point?: PluginLpsPoint;
  plane?: PluginLpsPlane;
  curve?: PluginLpsCurve;
  /** プラグイン自身の鍵。`getGeometryObjects` でそのまま返る。 */
  pluginKey?: string;
}

export interface PluginGeometryProposalResult {
  ok: boolean;
  ids?: string[];
  rejected?: { index: number; reason: string }[];
  error?: string;
}

export type PluginGeometryMeasureRequest =
  | { kind: "pointPlaneDistance"; point: PluginLpsPoint; plane: PluginLpsPlane }
  | { kind: "planeAngle"; a: PluginLpsPlane; b: PluginLpsPlane }
  | { kind: "planeFromPoints"; points: [PluginLpsPoint, PluginLpsPoint, PluginLpsPoint]; minSpacingMm: number }
  | { kind: "fitPlane"; points: PluginLpsPoint[] }
  | { kind: "curve"; curve: PluginLpsCurve }
  | { kind: "contour"; points: PluginLpsPoint[]; plane: PluginLpsPlane };

export type PluginGeometryMeasureResult =
  | {
      ok: true;
      distanceMm?: number;
      foot?: PluginLpsPoint;
      angleDeg?: number;
      plane?: PluginLpsPlane;
      rmsMm?: number;
      measurements?: PluginGeometryMeasurements;
    }
  | { ok: false; error: string };

/** 読み込み前の見積り（H10）。 */
export interface PluginVolumeEstimate {
  bytes: number;
  dims: [number, number, number];
  /** 患者座標（IOP/IPP）が揃っているか。false なら空間的な処理はできない。 */
  spatial: boolean;
}

/**
 * 書き出し（H22 / H23）で使う**格子の申告**。
 *
 * <p>プラグインが H10 で読んだボリュームの幾何をそのまま渡す。本体はこれと元シリーズの
 * スライス位置を突き合わせ、**一致しなければ書かない**（ずれた SEG / 線量を作らない）。
 */
export interface PluginExportGrid {
  dims: [number, number, number];
  /** 各軸の実効間隔 [mm]（[列, 行, スライス]）。 */
  spacing: [number, number, number];
  ipp: [number, number, number];
  iop: number[];
  sliceStep: [number, number, number];
}

/** 推論サーバーの口の失敗。`error` は固定の符号、`message` は利用者に出せる文。 */
export interface PluginInferenceFailure {
  ok: false;
  error: string;
  message: string;
  /** 同意の窓で利用者が取り消した（エラーとして出さない）。 */
  cancelled?: boolean;
}

/** 送った画像の格子に重なる体積の結果。並びは [列, 行, スライス]（列が最も速く進む）。 */
export interface PluginInferenceResult {
  /** mask = ラベル（uint8）、probability = 0〜1、image = 画素値（どちらも float32）。 */
  kind: "mask" | "probability" | "image";
  data: Uint8Array | Float32Array;
  labels: Array<{ value: number; name: string }>;
}

export type PluginInferenceOutcome =
  | {
      ok: true;
      changed: boolean;
      /** マスクの 0 でない画素の数。 */
      foreground: number;
      results: PluginInferenceResult[];
      /** サーバーが返した JSON の文字列（無ければ空）。点・箱・数値・文章はここから組み立てて `toAnnotations`・`showReport` へ。 */
      serverJson: string;
      model: string;
      version: string;
    }
  | PluginInferenceFailure;

export interface PluginInferenceShapes {
  /** 患者座標（LPS・mm）。 */
  points?: Array<{ lps: [number, number, number]; label?: string }>;
  /** 同じ画像の上の 2 隅。列・行とも fromLps < toLps。 */
  boxes?: Array<{ fromLps: [number, number, number]; toLps: [number, number, number]; label?: string }>;
}

/** 数値・分類・文章。宣言の範囲を外れたら出さない。 */
export interface PluginInferenceReport {
  title?: string;
  model?: string;
  values?: Array<{ name: string; value: number; unit: string; min?: number; max?: number }>;
  /** `classes` の名前はこの一覧にあるものだけ。 */
  allowedClasses?: string[];
  classes?: Array<{ name: string; probability?: number }>;
  texts?: string[];
}

/** プラグインが使うモデルの申告。`modelId`・`version` は `plugin.json` の `models[]` と同じ値。 */
export interface PluginModelRef {
  modelId: string;
  version: string;
  /** 実際に読み込む重みの SHA-256（16 進 64 文字）。渡すと、確認済みの重みと違えば未確認になる。 */
  weightsSha256?: string;
}

export type PluginModelCheckResult =
  | {
      ok: true;
      /** 使ってよいか。「確認済みだけ使う」がオフなら常に true。 */
      allowed: boolean;
      /** `plugin.json` の `models[]` に同じ id と版がある。 */
      registered: boolean;
      status: "CONFIRMED" | "NONCOMMERCIAL" | "UNCONFIRMED";
      confirmedOnly: boolean;
    }
  | { ok: false; error: "bad-model" | "model-ledger-unavailable" };

/** 検出・分類の所見 1 件。位置は `point`・`box`・`region` のどれか 1 つか、無し（検査全体の分類など）。 */
export interface PluginFinding {
  /** `allowedClasses` にある名前。 */
  className: string;
  /** 0〜1。 */
  probability?: number;
  /** 患者座標（LPS・mm）。 */
  point?: { lps: [number, number, number] };
  /** 同じ画像の上の 2 隅。列・行とも fromLps < toLps。 */
  box?: { fromLps: [number, number, number]; toLps: [number, number, number] };
  /** 同じ画像の上の閉じた多角形（3〜500 点）。 */
  region?: { points: Array<[number, number, number]> };
  /** 省略すると、位置に最も近い画像を本体が選ぶ。 */
  sopInstanceUid?: string;
  /** 多フレームの画像のフレーム番号（1 始まり）。 */
  frame?: number;
  /** モデルが付ける「要確認」の印。印を返さないモデルは省略する。 */
  needsReview?: boolean;
  /** 自由記述（2000 文字まで）。患者情報を含み得る扱いになる。 */
  note?: string;
}

export interface PluginFindingsRequest {
  series: { studyUid: string; seriesUid: string };
  model: { modelId?: string; name: string; version: string; weightsSha256?: string };
  /** モデルが返し得る分類名。これ以外の名前は断る。 */
  allowedClasses: string[];
  /** 1000 件まで。0 件も「実行して 0 件」として記録する。 */
  findings: PluginFinding[];
}

export type PluginFindingsResult =
  | { ok: true; runId: number; count: number }
  /** `index` は最初に外れた所見の番号（0 始まり）。1 件でも外れたら何も記録しない。 */
  | { ok: false; error: string; message: string; index?: number };

export interface PluginFindingsApi {
  record(request: PluginFindingsRequest): Promise<PluginFindingsResult>;
}

/**
 * 院内の推論サーバー（`remote-compute` の権限が要る）。画像は匿名化して、利用者の同意のあとに 1 回だけ送る。
 */
export interface PluginInferenceApi {
  servers(): Promise<{ ok: true; servers: Array<{ id: string; label: string; kind: string }> } | PluginInferenceFailure>;
  open(opts: {
    serverId: string;
    series: { studyUid: string; seriesUid: string };
    /** 使うモデルの申告。「確認済みだけ使う」がオンで未確認なら、画像を用意せずに止める。 */
    model?: PluginModelRef;
  }): Promise<
    | {
        ok: true;
        sessionId: string;
        /** "point"・"box"（対話型）か "infer"（モデルを選んで実行）。 */
        interactions: string[];
        models: Array<{ name: string; type: string; labels: Array<{ value: number; name: string }> }>;
        license: string;
        version: string;
        grid: PluginExportGrid;
      }
    | PluginInferenceFailure
  >;
  addPoint(sessionId: string, point: { lps: [number, number, number]; include?: boolean }): Promise<PluginInferenceOutcome>;
  addBox(
    sessionId: string,
    box: { fromLps: [number, number, number]; toLps: [number, number, number]; include?: boolean },
  ): Promise<PluginInferenceOutcome>;
  infer(
    sessionId: string,
    request: {
      model: string;
      params?: Record<string, unknown>;
      output?: "mask" | "probability" | "image";
      /** モデルがラベルを宣言しないときに、受け付ける値を指定する。 */
      labels?: Array<{ value: number; name: string }>;
      /** 確率の結果のとき、本体の「確率のしきい値」の初期値（0〜1）。省略は 0.50。 */
      threshold?: number;
      /** 確率の結果の名前（塗り ROI の名前の頭になる）。 */
      resultName?: string;
    },
  ): Promise<PluginInferenceOutcome>;
  /** 点・箱を `saveAnnotationState` の items にする。 */
  toAnnotations(
    sessionId: string,
    shapes: PluginInferenceShapes,
  ): { ok: true; items: PluginAnnotationItem[] } | PluginInferenceFailure;
  close(sessionId: string): Promise<void>;
  /** 数値・分類・文章を本体の窓で見せる（CSV に書き出せる）。 */
  showReport(report: PluginInferenceReport): { ok: true } | PluginInferenceFailure;
}

/** DICOM SEG として保存する要求（H22）。 */
/**
 * 保存する結果を計算したアルゴリズム（AI のモデルなど）の来歴。**結果が AI などの計算で作られたときは渡してください。**
 * DICOM には、SEG は区域ごと、計測 SR は計測値ごと、派生シリーズは ContributingEquipmentSequence に書きます。
 * 渡さなければ今までどおりです（SEG は `MANUAL`）。
 */
export interface PluginAlgorithm {
  /** 計算だけなら `AUTOMATIC`、利用者の手が入るなら `SEMIAUTOMATIC`。 */
  type: "AUTOMATIC" | "SEMIAUTOMATIC";
  /** モデル（アルゴリズム）の名前。64 文字まで。 */
  name: string;
  /** モデルの版。64 文字まで。 */
  version: string;
  /** 重みの SHA-256（16 進 64 文字）。 */
  weightsSha256?: string;
  /** 実行環境。512 文字まで。 */
  environment?: string;
}

/** `saveVolumeSeries` の要求。 */
export interface PluginVolumeSeriesRequest {
  /**
   * 患者・検査を引き継ぐシリーズ。省略すると**元の無いデータ（数値ファントムなど）として新しい検査**になる
   * （患者名・ID は `PHANTOM`）。
   */
  reference?: { studyUid: string; seriesUid: string };
  /** 格子が参照と同じ座標系にあるとき true（FrameOfReferenceUID を引き継ぐ）。省略は別の座標系。 */
  sameFrameOfReference?: boolean;
  /** 新しい格子。`loadVolume` が返す形と同じ。 */
  grid: PluginExportGrid;
  /** z-major（長さ = dims の積）。 */
  data: Float32Array;
  /** 省略は参照シリーズと同じ。参照が無いときは必須（PT は不可）。Parametric Map では無視して OT。 */
  modality?: "CT" | "MR" | "PT" | "NM" | "OT";
  /** `data` の単位。PT / NM では必須。 */
  unit?: string;
  /** NaN / Infinity を埋める値。含むのに指定が無ければ拒否（Parametric Map では使わず NaN のまま保存）。 */
  background?: number;
  window?: { center: number; width: number };
  /** 指定すると Parametric Map（実数のまま。確率マップなど）として保存する。 */
  parametricMap?: {
    /** 16 文字まで。ContentLabel にもなる。 */
    label: string;
    /** 64 文字まで。ContentDescription にもなる。 */
    explanation: string;
    /** UCUM。単位なしは `1`。 */
    unitCode: string;
    unitMeaning: string;
  };
  seriesDescription: string;
  derivationDescription?: string;
  algorithm?: PluginAlgorithm;
}

export interface PluginVolumeSeriesResult {
  ok: boolean;
  /** ユーザーが確認ダイアログで拒否した。 */
  cancelled?: boolean;
  studyInstanceUid?: string;
  seriesInstanceUid?: string;
  sopInstanceUids?: string[];
  error?: string;
}

/** 画像 1 枚の上の図形・文字。座標は画素座標 `[列, 行]`（左上隅が (0,0)。`getRois()` の `points` と同じ）。 */
export type PluginAnnotationItem = { sopInstanceUid: string; frameNumber?: number } & (
  | { type: "box"; from: [number, number]; to: [number, number] }
  /** `to` が矢の先。 */
  | { type: "arrow"; from: [number, number]; to: [number, number] }
  | { type: "polyline"; points: Array<[number, number]>; closed?: boolean }
  | { type: "point"; at: [number, number] }
  | { type: "text"; at: [number, number]; text: string }
);

export interface PluginAnnotationStateRequest {
  /** 図形が乗る画像のシリーズ。患者・検査もここから引き継ぐ。 */
  reference: { studyUid: string; seriesUid: string };
  items: PluginAnnotationItem[];
  seriesDescription?: string;
  /** ContentLabel（大文字・数字・_ の 16 文字に整える）。 */
  label?: string;
  algorithm?: PluginAlgorithm;
}

export interface PluginAnnotationStateResult {
  ok: boolean;
  cancelled?: boolean;
  seriesInstanceUid?: string;
  sopInstanceUid?: string;
  error?: string;
}

export interface PluginSegmentationRequest {
  /** 結果を AI などで計算したときの来歴（次の版以降）。 */
  algorithm?: PluginAlgorithm;
  /** 幾何・患者の継承元。**プラグインが H10 で読んだのと同じシリーズ**を指すこと。 */
  reference: PluginSeriesRef;
  /** マスクが乗っている格子（= H10 が返したボリュームの幾何）。 */
  grid: PluginExportGrid;
  seriesDescription?: string;
  /** 病変の追跡 ID（計測 SR の `trackingId` と同じ値を渡すと、同じ病変として結べる）。 */
  trackingId?: string;
  segments?: Array<{
    label: string;
    /** RGB 0..255。 */
    color?: [number, number, number];
    /** SegmentDescription へ入れる説明（体積などの計測結果）。 */
    description?: string;
    /** `grid.dims` のボクセル数と同じ長さ。**0 以外が前景**。 */
    data: Uint8Array;
  }>;
  /**
   * **ラベルの volume で渡す形（H64）**。`segments` の代わりに使う（どちらか一方）。
   * 1 ボクセル 1 値（0 は背景）で、`table` にある値だけがセグメントになる（前景の無いラベルは入らない）。
   * 多ラベル（例: 104 臓器）でも、セグメントごとに volume 大の配列を作らずに済む。
   */
  labels?: {
    /** `grid.dims` のボクセル数と同じ長さ・z-major（`loadVolume` と同じ並び）。 */
    data: Uint8Array | Uint16Array;
    table: Array<{ value: number; label: string; color?: [number, number, number]; description?: string }>;
  };
}

export interface PluginSegmentationResult {
  ok: boolean;
  /** ユーザーが確認ダイアログで拒否した。 */
  cancelled?: boolean;
  seriesInstanceUid?: string;
  sopInstanceUid?: string;
  /** 入力セグメントごとの前景ボクセル数（**0 のセグメントは保存されない**）。 */
  foregroundVoxels?: number[];
  error?: string;
}

/**
 * RTDOSE として保存する要求（H23）。
 *
 * <p>派生シリーズ（H4b）でも線量マップは保存できるが、他システムからは**ただの画像**に見える。
 * こちらは「線量」として読まれる。
 */
export interface PluginRtDoseRequest {
  reference: PluginSeriesRef;
  /** 線量が乗っている格子（= H10 が返したボリュームの幾何）。 */
  grid: PluginExportGrid;
  /** 吸収線量 [Gy]。`grid.dims` のボクセル数と同じ長さ。 */
  doseGy: Float32Array;
  /**
   * `doseGy` に `NaN` が含まれるなら**必須**（H4b の `background` と同じ作法）。
   * RTDOSE にパディングの概念は無く、0 Gy で埋めると「線量が無かった」と読まれるため、
   * 何で埋めるかを呼び出し側に必ず決めさせる。
   */
  backgroundGy?: number;
  seriesDescription?: string;
  doseType?: "PHYSICAL" | "EFFECTIVE" | "ERROR";
  /** DICOM の列挙値（既定 `PLAN`）。 */
  doseSummationType?: string;
  doseComment?: string;
  tissueHeterogeneityCorrection?: "IMAGE" | "ROI_OVERRIDE" | "WATER";
}

export interface PluginRtDoseResult {
  ok: boolean;
  cancelled?: boolean;
  seriesInstanceUid?: string;
  sopInstanceUid?: string;
  /** 格納値 → Gy の係数。 */
  doseGridScaling?: number;
  /** 量子化で生じる最大誤差 [Gy]（＝係数の半分）。 */
  quantizationErrorGy?: number;
  /** 背景で埋めたボクセル数（`NaN` だったところ）。 */
  filledVoxels?: number;
  /**
   * **出力はしたが DICOM の要求を満たしていない点。**
   * 核医学の線量評価に RT Plan は存在しないので、通常 1 件入る。
   */
  warnings?: string[];
  error?: string;
}

/**
 * 本体レポートへ差し込む解析結果（H25）。
 *
 * <p>本体の「レポートに解析結果を差し込む」仕組み（A14）をプラグインへ開いたもの。
 * 数値だけでなく**出自（`provenance`）と注意書き（`caveats`）を一緒に**渡す契約になっている。
 *
 * <p>🔴 **`caveats` は空にできない**（空なら拒否する）。レポートは人が読んで判断する最終成果物で、
 * 「注意書きを書き忘れた結果」が「注意の要らない結果」と同じ顔で載るのを防ぐため。
 */
/** 位置合わせの要求（H21）。 */
export interface PluginRegistrationRequest {
  fixed: PluginSeriesRef;
  moving: PluginSeriesRef;
  /** 既定 "rigid"。 */
  mode?: "rigid" | "deformable" | "rigid+deformable";
  options?: {
    metric?: string;
    pyramidMm?: number[];
    samplesPerIteration?: number;
    maxIterationsPerLevel?: number;
    seed?: number;
    limits?: { translationMm: number; rotationDeg: number };
    deformable?: {
      controlSpacingsMm?: number[];
      maxDisplacementMm?: number;
      regularizationWeight?: number;
    };
  };
}

/** 位置合わせの結果（H21）。数値は記録・表示用、`transform` はリサンプルへ渡す用。 */
export interface PluginRegistrationResult {
  /** fixed world → moving world の 4×4（row-major, 16 要素）。 */
  matrix: number[];
  center: [number, number, number];
  translationMm: [number, number, number];
  eulerDeg: [number, number, number];
  metric: string;
  metricValue: number;
  elapsedMs: number;
  aborted: boolean;
  hasDeformation: boolean;
  maxDisplacementMm: number;
  /** 本体の内部表現。**中身を見ない**で `resampleVolume` に渡す。 */
  transform: unknown;
}

export interface Viewer2DPluginHost extends PluginHostBase {
  surface: Viewer2DSurface;
  /** 表示中タイルへの操作（既存の runViewerCommand 経由）。 */
  actions: ViewerActions;
  /**
   * 操作対象タイルが「いま何を表示しているか」（fw/plugin-architecture.md §7 の H1）。
   *
   * <p>対象は `actions` の各コマンドと同一定義（選択タイル→無ければ全タイル）。
   * **呼ぶたびに現在値を読む関数**である点に注意: プラグインがダイアログを開いたまま
   * ユーザーがスライスを送ることがあるため、活性化時のスナップショットを配ってはいけない。
   */
  getTargets: () => ViewerTarget[];
  /**
   * 対象タイルの表示状態（H2）。`tileId` 省略時は対象の先頭タイル。取得不能なら null。
   * W/L はモダリティ値空間（CT なら HU）。単位は `unit`。
   */
  getViewState: (tileId?: string) => ViewerTileViewState | null;
  /**
   * 対象タイルのスライス 1 枚の**校正済み画素**（H3）。`tileId` 省略時は対象の先頭タイル。
   * 取得不能・`sliceIndex` が範囲外なら null。
   *
   * <p>値はモダリティ値（CT なら HU、SUV 校正済み PET なら SUV。単位は `unit`）で、
   * **表示 W/L は掛かっていない**＝定量処理に使える。カラー画像は輝度で `unit="raw"`。
   *
   * <p>1 回 1 スライス。シリーズ全体が要るなら `sliceIndex` を変えて回すこと
   * （512×512×500 で Float32 なら 500MB を超えるので、必要な範囲だけ読む設計にする）。
   *
   * <p>⚠ これは患者の生画素をプラグインへ渡す API である。プラグインは本体と同じ権限で動くため
   * （`plugin-manager-design.md` §8 の P3 サンドボックスは未実装）、**強制はまだ無い**。
   * 使うプラグインは `plugin.json` の `permissions` に `read-pixels` を宣言すること
   * （導入時の同意画面に表示される）。
   */
  getPixelData: (tileId?: string, opts?: ViewerPixelDataOptions) => Promise<ViewerTilePixelData | null>;
  /**
   * 対象タイルの**空間校正と、その出自**（H35）。`tileId` 省略時は対象の先頭タイル。
   * XA / XRF 以外、または解決できないなら null。
   *
   * <p>🔴 **数値だけでは足りない。** mm/px は `getPixelData().spacing` からも取れるが、
   * それが**実測（カテーテル法）／装置の校正値／幾何近似／未校正**のどれなのかが分からない。
   * アンギオは「近似には近似と書く」ことを要求する領域なので（`fw/angio-design.md` §7.4）、
   * 出自を渡さないとプラグインは**正しい注記を書けない**——数値だけ出して黙ることになる。
   *
   * <p>⚠️ **校正を「書く」口は無い**（意図的）。校正を確定するのは本体だけ
   * （スケールバーと計測ラベルを本体が描くため。§7.2 の単一入口）。
   */
  getSpatialCalibration: (tileId?: string) => ViewerTileSpatialCalibration | null;
  /**
   * 対象タイルの **XA 表示状態**（DSA・フレーム軸）（H36）。XA / XRF でなければ null。
   *
   * <p>🔴 **DSA 表示中は画素の意味が反転する。** 差分後は血管が正の大きな値になるので、
   * エッジ検出の向きもプロファイルの意味（対数を取るかどうか）も変わる。合成 imageId
   * （`graphy-dsa:`）は元の URL を持たないため、**受け取った側からは見分けられない**。
   * これが無いまま差分画像を測ると、**例外も警告も出ずに違う径が出る**。
   */
  getXaState: (tileId?: string) => ViewerTileXaState | null;
  /**
   * 対象タイルの **XA シネの時間軸**（H40）。XA / XRF でなければ null。
   *
   * <p>🔴 **fps だけでは足りない。** 「タグから決まったのか、どのタグも無くて既定値
   * （15fps）に落ちたのか」が分からないと、**フレーム番号を秒に換算してよいかを判断できない**。
   * 本体は既定値に落ちたランで TIMI フレームカウントの `TFC30` を出さないと決めている
   * （`fw/angio-design.md` §24.2）。プラグイン側だけが黙って既定値で埋めると、
   * **同じ製品の中で規則が食い違う**——だから生タグ・決定結果・各フレームの開始時刻を全部渡す。
   *
   * <p>🔑 経過時間は `frameStartTimesMs` の**差**で取ること。
   * **フレーム差 × 1/fps で代用しない**（`uniform` が false の可変レート収集で合わなくなる）。
   *
   * <p>⚠️ dataSet が**プリウォーム前**なら null。シネを一度再生すれば温まる。
   */
  getXaCine: (tileId?: string) => ViewerTileXaCine | null;
  /**
   * **アンギオ解析のレポート出力で、この本体が受け付ける拡張の一覧**。固定の文字列の配列で、読むだけ。
   *
   * <p>`"qca.lesions"` … `saveAngioReport` の `qca` に `lesions`・`lesionDetection`（病変の一覧と印の位置）を渡せる。
   * <p>`"analysis.tables"` … `publishAnalysisResult` の入力に `tables`（多列の表）を渡せる。
   *
   * <p>古い本体にはこのメンバ自体が無い（`undefined`）。その場合、プラグインは拡張の欄を付けず
   * 従来の要求を送り、「この本体では病変の表を SR・レポートに入れられない」ことを利用者に見せること。
   * 未知の欄は本体の側が黙って捨てうるので、**一覧に無い欄を送って保存したことにしない**。
   */
  getAngioReportFeatures: () => string[];
  /**
   * 対象タイルの **XA 投影幾何**（撮影角度・SID・SOD・検出器のピクセル間隔・主点）（H41）。
   * XA / XRF でなければ null。`tileId` 省略時は対象の先頭タイル。
   *
   * <p>2 方向のアンギオを対応付ける・3D に再構成するのに要る値。**読めないときは `geometry` が null で、
   * 理由が `missing` に入る**（`noDataSet` / `noAngles` / `noDistances` / `noImagerSpacing` / `noImageSize`）。
   * 0 や既定値で埋めない——埋めた角度は、もっともらしい線を引いてしまう。
   *
   * <p>🔴 `imagerSpacingMm` は**検出器面**の値で、`getSpatialCalibration` の校正済み mm/px とは別物
   * （3D 再構成は校正値を使わない。二重補正になる）。
   *
   * <p>⚠️ 主点は**画像中心と仮定**している（`FieldOfView*` による切り出しや装置側の回転・反転があるとずれる）。
   * dataSet が**プリウォーム前**なら `noDataSet`。シネを一度開けば温まる。
   */
  getXaGeometry: (tileId?: string) => ViewerTileXaGeometry | null;
  /**
   * **開いていない XA シリーズ**の幾何・フレーム数・画像サイズ（H42）。2 方向（A・B）を 1 つのプラグイン窓で
   * 同時に扱うための口。`getXaGeometry` はタイル単位、こちらはシリーズ単位。
   *
   * <p>読めない部分は null（理由は `missing`）。0 や既定値で埋めない。対象は `ref.sopInstanceUid` のインスタンスで、
   * 省略すると**先頭のショット**（XA のシネは 1 インスタンスのマルチフレーム）。複数あれば `instanceCount` が 1 を超え、
   * `shots` に 2D ビューアの「ショット」と同じ並びで入る。古い本体は `shots` を返さない（undefined）。
   * `studyUid` 省略時は開いているタイルから解決。患者をまたぐ参照は拒否。
   *
   * <p>`pixelIntensityRelationship` は `PixelIntensityRelationship (0028,1040)`（LIN / LOG。無ければ null）。
   * 径の測り方（対数変換の要否）を決めるのに要る。古い本体はこのフィールドを返さない（undefined）。
   *
   * <p>`cine` は撮影情報（fps・各フレームの開始時刻・出自）。cQFR / aQFR のフレームカウントを、開いていないシネで
   * 数えるのに要る（H40 `getXaCine` と同じ決め方）。dataSet が読めなければ null。古い本体は返さない（undefined）。
   */
  readXaSeries: (ref: PluginSeriesRef) => Promise<import("./pluginXaSeriesApi").PluginXaSeriesInfo | null>;
  /**
   * **開いていない XA シリーズの 1 フレーム**の校正済み画素（H42）。`frameIndex` は 0 起点。
   * 範囲外は null（黙って別フレームにならない）。DSA（差分）は掛けない＝ネイティブのフレーム。
   * `loadVolume` は IPP の無い XA シネに使えない（1 フレーム分しか返らない）ので、これを使う。
   */
  readXaSeriesFrame: (
    ref: PluginSeriesRef,
    frameIndex: number,
  ) => Promise<import("./pluginXaSeriesApi").PluginXaSeriesFrame | null>;
  /**
   * **再構成済み 3D 血管モデルの一覧**（H11）。新しい順。まだ 1 件も無ければ空配列。
   *
   * <p>点列を含まない要約だけを返す（モデル本体は `getVesselModel()` で取る）。
   * `diameterCalibrated` が false のモデルは**断面積が作れない**＝FFR の入力にならない。
   */
  listVesselModels: () => XaVesselModelSummary[];
  /**
   * **再構成済み 3D 血管モデル**（H11）。`runId` 省略時は最も新しいもの。無ければ null。
   *
   * <p>中心線（患者 LPS mm）・点ごとの内腔径・分岐のトポロジ（`parentId`）と、
   * **校正と出自**が入る。プラグインが登録する（H73）。🔴 **`kind` で見分けること**: `xa-*`（XA の 2 方向の再構成）と `ct-vessel`（CT のマスクの幾何）で `provenance` の形が違う。`runId` 省略時は最も新しいものなので、XA と CT が混ざると CT が返りうる。
   *
   * <p>🔴 **測れなかった点の径は `null`。** 0 や補間値で埋めていない——埋めた値は
   * 「そこが細い / 太い」という所見に化ける。**受け取った側が埋めるのも同じ理由でやめること。**
   *
   * <p>🔴 **`calibration.diameterMethod` を必ず見る。** 半値法と密度計測では径の絶対値が
   * 10% 以上違い、断面積はその 2 乗で効く（`fw/angio-design.md` §16.4 / §16.5）。
   * 係数を定数として持ち回らないこと——断面の形で 0.745〜0.918 まで動く。
   *
   * <p>⚠️ **セッション限り**。アプリを閉じると消える（結果そのものの保存は SR）。
   */
  getVesselModel: (runId?: string) => VesselModel | null;
  /**
   * **解析結果（点ごとの値）を書き戻す**（H12）。3D ウィンドウが色マップと凡例で表示する。
   *
   * <p>確認ダイアログは出ない（DICOM を書かない。表示だけ）。出自（プラグイン id・名前・版）は
   * **host が入れる**ので名乗らなくてよい。同じ `runId` に入れ直すと置き換わる。
   *
   * <p>🔴 **本体は値の意味を解釈しない。** 閾値も正常/異常の判定も持たず、
   * `range[0]` を赤・`range[1]` を青に写すだけ（FFR のように**低いほど悪い**量に合わせてある）。
   * 高いほど悪い量は**同じ向きで描かれる**ので、符号を反転して渡すこと。
   *
   * <p>🔴 **壊れた入力は黙って落とさずエラーを返す**——未知の `segmentId`、範囲外の `index`、
   * 非有限の値、退化した `range`。捨てて残りを採用すると**ずれたまま色が乗り**、
   * 値が付いているぶん誰も間違いに気付けない。
   *
   * <p>`disclaimer` は**そのまま画面に出る**（本体は要約も書き換えもしない）。FFR は治療方針を
   * 左右する値なので、モジュールの限界を書くこと。校正の縮退区分（近似か未校正か）は
   * host が凡例の脇に必ず出す。
   *
   * <p>**成功すると、本体の 3D 画面（`#geometry3d`）が開く**（開いていれば前面に出て、中身が差し替わる）。
   * 色が見える場所はここしかない。木（分岐部の XA・CT 由来）は区間ごとに 1 物体で描かれ、色も `segmentId` で区間ごとに乗る（値の無い区間は「値なし」）。
   */
  putVesselAnalysis: (runId: string, result: XaVesselAnalysisInput) => VesselAnalysisResult;
  /**
   * **プラグインが作った 3D 血管モデルを登録する**（H73）。本体の 3D 表示と、`listVesselModels` /
   * `getVesselModel`（QFR など他の解析）が読む登録簿へ入る。同じ `runKey` は置き換える。
   * 登録はセッション限り。`runId`（`plugin:<プラグイン id>:<runKey>`）・登録時刻・出自（プラグインの id・名前・版）は
   * **host が入れる**（プラグインに名乗らせない）。
   *
   * <p>🔴 **壊れた入力は理由つきで拒否する**（登録されない）。測れなかった点の径は `null`（0 や補間値で埋めない）。
   * `diameterCalibrated: false`（未校正）のモデルは**全点 `null`** でなければ拒否する——px の値が mm の顔で
   * FFR の入力に入る事故を入口で止める。点は有限、セグメントは 1 つ以上・各 2 点以上、`diameterMm` は点と同数、
   * `parentId` は他のセグメントの id、総点数は 20000 以下。
   */
  registerVesselModel: (model: VesselModelInput) => RegisterVesselModelResult;
  /**
   * **登録した 3D 血管モデルの 3D 画面（`#geometry3d`）を開く**（H74。開いていれば前面に出て、中身が差し替わる）。
   * `runId` は `registerVesselModel` の戻り。色は乗らない（色は `putVesselAnalysis` が成功したときに、同じ画面へ乗る）。
   * 🔴 開けないときは理由つきで `ok: false`（モデルが無い・中心線が 2 点未満の区間がある）。何もせず成功を返さない。
   */
  openVesselModel3d: (runId: string) => { ok: true } | { ok: false; error: string };
  /**
   * 処理結果（値マップ）を対象タイルの**表示中スライスへ重ねて見せる**（H4a）。
   * `tileId` 省略時は対象の先頭タイル。rows/cols が現在スライスと不一致なら false。
   *
   * <p>プラグインは**値だけ**渡し、色付け（window / LUT / 不透明度）は本体が行う。
   * `NaN` の画素は透明になるので、マスクや部分的なマップをそのまま渡せる。
   * 出所が分かるように、本体が画像の左下にプラグイン名のラベルを出す。
   *
   * <p>オーバーレイは**出したスライスに紐付く**（他スライスでは自動的に隠れ、戻ると再表示。
   * シリーズ / C・T 切替では破棄）。**これは表示だけ**で保存はしない。
   * 保管庫 / PACS へ残すなら `saveDerivedSeries()`（H4b）を使う。
   */
  showOverlay: (tileId: string | undefined, overlay: ViewerOverlay) => boolean;
  /** プラグインオーバーレイを消す（H4a）。`tileId` 省略時は対象タイル全部。 */
  clearOverlay: (tileId?: string) => void;
  /**
   * **ラベルの volume をビューアの Mask として読み込む**（H65）。ROI マネージャに出て、セグメントの札には表の名前が出る。
   * 格子は `loadVolume` が返したもの（`dims`・`ipp`・`sliceStep`）を渡す。スライスが IPP で 0.5 mm 以内に揃わなければ拒否。
   * 前景の無いラベルは入らない（255 ラベルまで）。**表示だけで保存はしない**（保存は `saveSegmentation`）。
   */
  showLabelVolume: (tileId: string | undefined, req: ViewerLabelVolume) => Promise<ViewerLabelVolumeResult>;
  /**
   * 処理結果を**派生シリーズとして保存する**（H4b）。standalone はローカル保管庫、
   * web は外部 PACS（STOW-RS）へ書き戻す。
   *
   * <p>**本体が必ず確認ダイアログを出す**（抑止不可）。ユーザーが拒否すると
   * `{ ok: false, cancelled: true }` が返る。プラグインが黙って保存することはできない。
   *
   * <p>**幾何はプラグインに書かせない**: 各フレームは「元シリーズのどのスライスに対応するか」
   * （`sliceIndex`）だけを申告し、IPP / IOP / PixelSpacing / スライス厚は本体が元シリーズから
   * 引き継ぐ。`rows`/`cols` は元スライスと一致していること。
   *
   * <p>**単位**: 校正（SUV・%ID/cc・SUVR）が掛かったシリーズでは `unit` が必須（無いと拒否）。`getPixelData().unit` と
   * 同じ単位を渡すと、値・`background`・`window` を元の単位（Bq/mL など）へ戻して保存する。別の単位（Gy など）はそのまま
   * 保存し、元が PET なら `Units` は `NONE` になる。
   *
   * <p>画素は Float32 → 16bit signed ＋ Rescale で保存される（HU のような整数はそのまま、
   * 確率マップのような小さい実数は値域から係数を決めて量子化）。**`NaN` を含むなら `background`
   * が必須**（未指定は拒否。指定値は `PixelPaddingValue` にも書かれる）。
   * 保存されたシリーズは `SeriesDescription` に `[Plugin] ` 接頭辞が付き、
   * `DerivationDescription` / `ContributingEquipmentSequence` にプラグイン id・版が記録される。
   */
  saveDerivedSeries: (
    tileId: string | undefined,
    req: ViewerDerivedSeriesRequest,
  ) => Promise<ViewerDerivedSeriesResult>;
  /**
   * 計測を **DICOM SR（構造化レポート）** として保存する（H9）。
   *
   * <p>**本体が必ず確認ダイアログを出す**（抑止不可）。ユーザーが拒否すると
   * `{ ok: false, cancelled: true }` が返る。
   *
   * <p>**DICOM はプラグインに書かせない**: 「何を測ったか」（病変ごとの追跡 ID・長径/短径・
   * 参照画像）と所見テキストを渡すだけで、SR の構造・UID 採番・患者/検査属性の引き継ぎは
   * 本体が行う。計測種別は表にあるもの（長径・短径・体積・質量・吸収線量・時間積分放射能・
   * 有効半減期・BED・EQD2・面積・平均値・標準偏差）だけで、**未知の種別は拒否される**
   * （黙って落とすと「入れたはずの計測が無いレポート」ができるため）。
   *
   * <p>保存された SR は `SeriesDescription` に `[Plugin] ` 接頭辞が付き、
   * `ContributingEquipmentSequence` にプラグイン id・版が入る。文書は **UNVERIFIED**
   * （アプリが読影医の確認行為を騙らない）。
   */
  saveStructuredReport: (tileId: string | undefined, req: ViewerSrRequest) => Promise<ViewerSrResult>;
  /**
   * **PDF の文書を DICOM（Encapsulated PDF）として検査に足す**（本体の次の版以降）。
   *
   * <p>**本体が必ず確認ダイアログを出す**（抑止不可）。患者・検査の属性は本体が表示中の検査から
   * 引き継ぐ（プラグインは指定できない）。`SeriesDescription` に `[Plugin] ` が付き、出所が記録される。
   */
  saveEncapsulatedPdf: (tileId: string | undefined, req: ViewerPdfDocumentRequest) => Promise<ViewerSrResult>;
  /**
   * **アンギオ解析の結果を、本体と同じ SR として保存する**（H37）。
   *
   * <p>**本体が必ず確認ダイアログを出す**（抑止不可）。ユーザーが拒否すると
   * `{ ok: false, cancelled: true }` が返る。
   *
   * <p>中身（QCA / QVA / QLV / 3D QCA）と書き手は**本体の解析ダイアログと同一**なので、
   * プラグインが出す SR は本体が出すものと同じ構造・同じコードになる。プラグイン側で
   * DICOM を組み立てないこと（H4b / H9 と同じ方針）。出所は host が入れる
   * （`SeriesDescription` に `[Plugin] `／`ContributingEquipmentSequence` に id・版）。
   *
   * <p>🔴 **スタディはプラグインが選べない**（表示中のものになる）。参照する SOP は
   * **そのタイルが開いている並びの中**に無ければ拒否される——書き手は参照インスタンスから
   * 患者・スタディを継承するので、他患者の SOP を渡せると**その患者の検査にレポートが生える**。
   * 3D QCA の方向 B は別シリーズ＝別タイルなので、**両方の SOP を開いているタイルから呼ぶ**こと。
   */
  saveAngioReport: (
    tileId: string | undefined,
    req: ViewerAngioReportRequest,
  ) => Promise<ViewerSrResult>;
  /**
   * **表示状態（XA GSPS）を保存する**（H38）。
   *
   * <p>**本体が必ず確認ダイアログを出す**（抑止不可）。出所は host が入れる。
   * DSA のマスク・ピクセルシフト・VOI・空間校正・描画が入る唯一の器なので、
   * **解析結果を再現できる**ようにするにはこれが要る。
   *
   * <p>🔴 H37 と同じ制約——**スタディはプラグインが選べず**、参照 SOP が
   * **そのタイルの並びに無ければ拒否**される。
   *
   * <p>⚠️ **読み込み（適用）の口は無い**（意図的）。GSPS をビューポートへ当てるのは表示の仕事で、
   * プラグインは当たった結果を `getSpatialCalibration()` / `getXaState()` で見れば足りる。
   */
  savePresentationState: (
    tileId: string | undefined,
    req: ViewerPresentationStateRequest,
  ) => Promise<ViewerSrResult>;
  /**
   * **解析結果をレポートへ差し込める形で登録する**（H39）。DICOM は書かない。
   *
   * <p>確認ダイアログは出ない——実際にレポートへ差し込むのは利用者の操作
   * （レポート画面の「解析結果を差し込む」）で、ここはその候補に載せるだけ。
   *
   * <p>host が入れるもの: **id の名前空間**（🔴 素通しにすると**本体の解析結果を差し替えられる**）、
   * 表示中のスタディ / シリーズ、出自のプラグイン名と版、研究用である旨の 1 行。
   *
   * <p>🔴 **`caveats` は 1 つ以上必須**（空白だけは数えない）。host が研究用の 1 行を足すので
   * 形式上は空でも通るが、**その解析に固有の限界**——半値法の系統誤差・単一投影・未校正など、
   * 数値の意味を変える事情——を知っているのはプラグイン側だけ。
   *
   * <p>登録簿は**セッション限り・直近 20 件**。メインウィンドウを閉じると消える。
   */
  publishAnalysisResult: (
    tileId: string | undefined,
    input: PluginAnalysisInput,
  ) => { ok: boolean; error?: string };
  /**
   * ユーザーが描いた **ROI（計測・幾何注釈）を読む**（H5）。`tileId` 省略時は**対象タイル全部**
   * （ベースラインと追跡を並べて開いている場合に両方読めるようにするため。H1〜H4 の「先頭タイル」と違う）。
   * ROI が無ければ空配列。
   *
   * <p>長径・短径は**2 系統返る**（`measurements`）。Bidirectional はユーザーが軸を明示的に引くので
   * `length` / `shortAxis`（ツール値）を、楕円・矩形・自由曲線は `longAxisMm` / `shortAxisMm`
   * （形状から本体が算出＝最遠 2 点と、それに直交する広がり）を使う。**黙って片方を代入しない**。
   * 画素間隔が不明なシリーズでは算出値は `undefined`（mm を捏造しない）。
   *
   * <p>`roiUid` は ROI の永続化で同じ UID のまま読み戻されるが、ROI を消して作り直せば別 UID になる。
   * 時系列で同じ病変を追うなら `sopInstanceUid` ＋ `points`（画素座標）＋プラグイン自身の ID でも記録すること。また `zScope === "all"`（global ROI）は
   * `sliceIndex` / `sopInstanceUid` が「いま見ているスライス」を指すだけなので、計測記録では弾くこと。
   *
   * <p>**呼ぶたびに現在値を読む**。ユーザーは ROI を編集し続けるので、活性化時の
   * スナップショットを持ち回らないこと。
   */
  getRois: (tileId?: string) => ViewerTileRoi[];
  /**
   * **ラベルマップ（Wand・ブラシ等で作ったマスク）のセグメントの一覧**（H80）。`tileId` 省略時は対象タイル全部。
   *
   * <p>Wand・ブラシが書くのは**注釈ではなくセグメンテーション**なので、{@link getRois} には**出ない**。
   * ROI マネージャには「マスク」として出ている。ここで返すのは、そのタイルが**今表示しているスタック**に
   * 乗っているものだけ（別シリーズ・閉じたタイルのものは出ない）。`label`＝マスクの名前、`segmentLabel`＝
   * セグメントの名前で、付いていなければ `null`（名前を作らない）。
   *
   * <p>**呼ぶたびに現在値を読む**。変更は {@link subscribeSegments} で知れる（古い本体には無い）。
   * 古い本体ではこのメンバが無い（`typeof host.listSegments === "function"` で調べること）。
   */
  listSegments: (tileId?: string) => ViewerTileSegment[];
  /**
   * **マスク（セグメント）の追加・塗りの変更・名前の変更・削除の通知を受ける。** 何が変わったかは渡さないので、
   * `listSegments` と `loadSegmentMask` で読み直す。続けて来る変更は 1 回にまとめる。戻り値を呼ぶと解除。
   * **次の本体の版以降**（`typeof host.subscribeSegments === "function"` で調べること）。
   */
  subscribeSegments: (listener: () => void) => () => void;
  /**
   * **1 セグメントのマスクを読む**（H81）。`getRois` と `getPixelData(tileId, { sliceIndex })` と**同じ
   * スタック順の `sliceIndex`** で、**前景のあるスライスだけ**（疎）を cols×rows の 0/1（行優先）で返す。
   *
   * <p>🔴 H10（`loadVolume`）の格子ではない。H10 は法線方向の昇順（NM は逆順・等間隔でないシリーズは読めない）で、
   * マスクはタイルのスタック順のまま。値を測るなら `getPixelData(tileId, { sliceIndex })` の同じ画素を読む。
   * 返すのは**コピー**（labelmap は書き換わらない）。
   *
   * <p>見つからない id・別スタック・登録に無い `segmentIndex`・前景が 1 つも無い場合は `null`（空の成功を
   * 返さない）。返す大きさが 256 MiB（cols×rows×スライス数のバイト）を超えるときは**例外**（理由つき）。
   */
  loadSegmentMask: (tileId: string | undefined, segmentationId: string, segmentIndex: number) => Promise<PluginSegmentMask | null>;
  /**
   * ユーザーが置いた **3D ROI（箱・楕円体・球と、3D の 2 点定規）を読む**。座標は**患者 LPS の mm**
   * （画素座標ではない）。`getRois()`（2D 注釈）とは別系統で、`id` は `roiUid` と別物。
   * 読めるのはこの窓が読み込んだシリーズ分。呼ぶたびに現在値を読む。読み取り専用。
   * `patientKey` などは本体が持っていなければ null（推測で埋めない）。
   */
  getRois3d: () => PluginRoi3d[];
  /** 3D ROI の追加・変更・削除を購読する。差分は渡さない（受けたら `getRois3d()` を読み直す）。返り値で解除。 */
  subscribeRois3d: (listener: () => void) => () => void;
  /**
   * ROI に紐付けた**このプラグインの属性**を読む（H5）。未設定なら空オブジェクト。
   * キーは自動で `plugin.<pluginId>.` 名前空間に置かれるので、他プラグインや本体の属性とは混ざらない。
   */
  getRoiMeta: (roiUid: string) => Record<string, string>;
  /**
   * ROI に**このプラグインの属性**を書く（H5）。既存キーはマージ更新。ROI が無ければ false。
   * 例: 病変の追跡 ID・標的/非標的の区分・測定ステータス。
   *
   * <p>属性は **ROI と同じ寿命**を持つ。本体は ROI を患者単位で永続化するので、
   * アプリを再起動しても ROI と一緒に属性も戻る。ROI を消せば属性も消えるため、
   * ROI に依存しない記録（評価履歴など）は `saveStore()`（H8）に置くこと。
   */
  setRoiMeta: (roiUid: string, patch: Record<string, string>) => boolean;
  /**
   * **ROI（楕円・矩形）を、表示中のスライスへ作る。** `tileId` 省略時は対象タイルの先頭。
   * 中心は患者座標 LPS（mm）の `centerLps`、または表示中のスライスの画素座標 `[列, 行]` の `centerPx`（`getRois()` の `points` と同じ座標。**画素の左上隅が原点**: 画素 (i, j) の中心は (i+0.5, j+0.5)。幾何の有無によらず同じ）の**どちらか一方**。
   * LPS の中心は表示中のスライスの面内であること（面外は `off-slice` で拒否。別のスライスへは作らない）。成功すると、作った ROI の中心（LPS）も返る。
   * 半径（矩形は半幅）は**表示の水平・垂直方向**の mm。作った ROI には本体が出自の印（このプラグイン）とラベルを付け、
   * ROI マネージャで見分けられる。保存は本体が予約する。AI ツール（`effect: "write"`）から呼ぶときは、その実行前に本体が利用者の確認を出す。
   * **多角形・自由曲線も作れる**（`tool: "PolygonROI" | "FreehandROI"`）。頂点を `verticesLps`（LPS mm）か `verticesPx`（表示中スライスの画素座標）の
   * **どちらか一方**で順に渡す（閉じるので始点を繰り返さない。多角形 3〜64 点、自由曲線 3〜256 点）。全頂点が表示中のスライスの面内であること。
   * 自己交差・面積ゼロの形は `self-intersecting` / `degenerate` で拒否する。`radiiMm` / `centerLps` / `centerPx` は使わない。
   * **長径・短径（RECIST の 2 軸）も作れる**（`tool: "Bidirectional"`）。`longAxisLps` と `shortAxisLps`（各軸の両端 2 点・LPS mm）、または
   * `longAxisPx` と `shortAxisPx`（表示中スライスの画素座標）の**どちらか一方**で渡す。短径は長径に直交し、長径の線分と交わること（満たさない形は `bad-axes`）。
   * 全点が表示中のスライスの面内であること。作った ROI は本体の長径・短径ツールで引いたものと同じ扱いで、端点を動かして直せる。
   * **点 ROI も作れる**（`tool: "PointROI"`）。`centerLps` か `centerPx` の**どちらか一方**で 1 点だけ渡す（`radiiMm` は使わない。渡すと `bad-request`）。
   * 本体の点 ROI ツールで置いたものと同じ扱いで、ドラッグで動かせる。`getRois()` では `points` が 1 点になる。
   * **統計の文字を消せる**（`showStats: false`。省略は true。boolean 以外は `bad-request`。次の版以降）。ROI の脇と、表示設定が右下の一覧のときの一覧・番号に、面積・平均値などの文字を出さない
   * （ROI が多くて文字が折り重なるとき用）。**統計の計算は止めない**（ROI マネージャの値・`getRois()` の統計は今までどおり）。出さないのはこのプラグインが作った ROI だけで、利用者の ROI・他のプラグインの ROI には効かない。
   * 古い本体はこの項目を無視して統計の文字を出す（エラーにはならない）。
   */
  createRoi: (
    tileId: string | undefined,
    req: import("../viewer/roiCreate").CreateRoiRequest,
  ) => { ok: true; roiUid: string; centerLps: [number, number, number] } | { ok: false; reason: import("../viewer/roiCreate").CreateRoiFailure };
  /** `createRoi` で**このプラグインが作った** ROI だけを消す（本体や他プラグインの ROI・ロック中は消えず false）。 */
  removeCreatedRoi: (roiUid: string) => boolean;
  /**
   * **ROI を提案する。** 患者座標 LPS（mm）の輪郭を、そのタイルが表示中のスタックの、全頂点が半スライス間隔以内に
   * 乗るスライスへ置く（乗るスライスが無いものは置かず `rejected` に理由を返す。近いスライスへ寄せない）。
   * 画面には破線と「提案: <プラグイン名>」で出て、利用者が採用・破棄・修正する。採否は {@link getRois} の
   * `review`、出所は `provenance` で読める。採用前のものは DICOM へ書き出さない。確認の窓は出ない。
   * **次の本体の版以降**（`typeof host.proposeRois === "function"` で調べること）。
   */
  proposeRois: (
    tileId: string | undefined,
    rois: Array<{ kind: "closedPolygon" | "closedSpline" | "openPolyline" | "point"; pointsLps: [number, number, number][]; label?: string }>,
  ) => Promise<{ ok: boolean; roiUids?: (string | null)[]; rejected?: { index: number; reason: string }[]; error?: string }>;
  /** {@link proposeRois} で置いたうち、**このプラグインの、採用も修正もされていないもの**だけを消す。消した数。 */
  withdrawRoiProposals: (roiUids: string[]) => number;
  /** `showLabelVolume` で**このプラグインが出した** Mask（返った `segmentationId`）だけを消す（本体・他プラグイン・利用者の Mask、ロック中は消えず false）。 */
  removeLabelVolume: (segmentationId: string) => boolean;
  /**
   * **表示位置を移動する**（H14）。結果の一覧から「その ROI のスライス」へ飛ぶ用途。
   *
   * <p>範囲外は端に丸める。**読み出し（`getPixelData`）とは別**にしてあるので、
   * 読むだけで画面が動くことはない。`tileId` 省略時は対象タイル。
   */
  /**
   * **シリーズ 1 本をボリュームとして読む**（H10）。校正済みの値と**患者 LPS の幾何**が付く。
   *
   * <p>`getPixelData`（1 枚ずつ・開いているタイルのみ）では複数シリーズの格子の対応が組めない
   * （線量評価は 4〜5 時点 ×（SPECT ＋ CT）を扱う）。ここは**開いていないシリーズ**も読める。
   *
   * <p>★ **1 回 1 ボリューム。** まとめて返す API にすると呼び出し側がメモリを見積もらなくなる。
   * 大きさは {@link estimateVolume} で**先に**聞ける。`studyUid` 省略時は開いているタイルから解決。
   *
   * <p>🔴 **スライスが等間隔でないシリーズ（欠損・不等間隔・重複）は例外**（`name` が
   * `NonUniformSliceSpacingError`。メッセージに種別と間隔の範囲）。この格子は z の刻みを 1 つしか持てず、
   * 等間隔でないまま返すと位置・体積・重心が黙って誤るため。`null` は幾何が無い・読めないときだけ。
   * 位置合わせ（`registerVolumes`）も同じ読み込みを通るので、等間隔でないシリーズは同じ例外で断られる。
   */
  loadVolume: (
    ref: PluginSeriesRef,
    onProgress?: (loaded: number, total: number) => void,
  ) => Promise<PluginVolume | null>;
  /** 読み込み前の大きさの見積り（H10）。 */
  estimateVolume: (ref: PluginSeriesRef) => Promise<PluginVolumeEstimate | null>;
  /**
   * **指定した平面の断面を本体に計算させる。** 返る体積の形は `loadVolume` と同じで、値も同じ（丸めない）。
   * 元の画像の外は `NaN`。厚みの中に 1 点でも外があれば、その画素は `NaN`。開いているシリーズだけ。
   * 古い本体ではこのメンバが無い（`typeof host.reslice === "function"` で調べること）。
   */
  reslice: (spec: PluginResliceSpec, onProgress?: (fraction: number) => void) => Promise<PluginVolume | { error: string }>;
  /**
   * **同じ断面を派生シリーズとして保存する。** 値はモダリティ値（SUV などの校正は割り戻す）で、元の単位を付ける。
   * **本体が必ず確認ダイアログを出す**（抑止不可）。web 版は `desktop-only` で断る。
   */
  saveReslice: (request: PluginResliceSaveRequest) => Promise<PluginVolumeSeriesResult>;
  /**
   * 指定の平面で Slicer（斜断面の画面）を開く。画面には指定したプラグインの名前と「指定に戻す」が出る。
   * 同じシリーズの Slicer が開いていれば、その画面の断面が切り替わる。`interpolation` は使わない（本体の設定に従う）。
   */
  openReslice: (spec: PluginResliceSpec) => Promise<PluginOpenResliceResult>;
  /**
   * **患者座標の形（点・平面・曲線・輪郭）を読む。** 開いているシリーズのもの。値は本体が計算して返す。
   * 古い本体ではこのメンバが無い（`typeof host.getGeometryObjects === "function"` で調べること）。
   */
  getGeometryObjects: (filter?: { seriesUid?: string; frameOfReferenceUid?: string; kinds?: PluginGeometryKind[] }) => Promise<PluginPatientGeometry[]>;
  /**
   * **形を提案する。** 患者の ROI の保存ファイルに「提案」として残る（利用者が採否を決める）。
   * 出所（プラグインの id・版・時刻）は本体が入れる。開いている、保管庫のシリーズだけ。
   */
  proposeGeometryObjects: (reference: PluginSeriesRef, objects: PluginGeometryProposal[]) => Promise<PluginGeometryProposalResult>;
  /** 自分が提案して、まだ採否の決まっていないものだけを取り下げる。返すのは消した数。 */
  withdrawGeometryProposals: (ids: string[]) => Promise<number>;
  /** このウィンドウで形や ROI が保存されたときに呼ばれる。返り値は解除の関数。 */
  subscribeGeometryObjects: (listener: () => void) => () => void;
  /** 保存せずに計算だけする（本体の一覧と同じ計算）。 */
  measureGeometry: (request: PluginGeometryMeasureRequest) => PluginGeometryMeasureResult;
  /**
   * **位置合わせを実行する**（H21）。剛体・非剛体・その両方。本体の検証済み実装
   * （`fw/registration-design.md`）をそのまま使う。
   *
   * <p>★ **プラグインが持っているボリュームは渡せない**（シリーズ参照だけを受ける）。
   * Worker へは画素バッファを*転送*するので、渡した側の配列は detach されて壊れるため。
   */
  registerVolumes: (
    req: PluginRegistrationRequest,
    onProgress?: (fraction: number, stage: string) => void,
  ) => Promise<PluginRegistrationResult | null>;
  /**
   * 位置合わせの結果で `source` を `target` の格子へリサンプルする（H21）。
   *
   * <p>向きは本体と同じ **target world → source world**（pull-back）。
   * **範囲外は `NaN`**（0 で埋めない ＝「視野の外」と「空気」を混同しない）。
   */
  resampleVolume: (
    source: PluginVolume,
    transform: unknown | null,
    target: PluginVolumeGrid,
  ) => PluginVolume;
  /**
   * 位置合わせの結果で、**患者 LPS（mm）の点列を写す**（H82）。ROI の頂点や重心を別の時点の画像上へ投影する用途。
   *
   * <p>向きは `resampleVolume` と同じ **fixed world → moving world**。**前の時点を fixed、今の時点を moving** にして
   * `registerVolumes` を実行すると、前の時点の点が今の時点の画像上の位置へ写る。**逆変換は提供しない**
   * （変形場には逆が無い。fixed・moving の選び方で足りる）。`transform` が `null` なら恒等。
   *
   * <p>`target`（今の時点の格子）を渡すと、各点に `outOfFov`（格子の外か）が付く。座標は**丸めず**、変換が
   * 返せなければ NaN（0 で埋めない）。**結果は「候補位置」で、位置合わせの精度（mm）は保証しない**
   * （返るのは `registerVolumes` の類似度と最大変位だけ）。確定は読影者が画像で確かめる。
   */
  projectPoints: (
    transform: unknown | null,
    points: ReadonlyArray<readonly [number, number, number]>,
    target?: PluginVolumeGrid,
  ) => PluginProjectedPoint[];
  /**
   * マスクを **DICOM SEG** として保存する（H22）。
   *
   * <p>**本体が必ず確認ダイアログを出す**（抑止不可）。拒否されると `{ ok: false, cancelled: true }`。
   *
   * <p>**DICOM はプラグインに書かせない**: 渡すのは「どのシリーズの、どの格子の、どのラベルか」だけで、
   * SEG の組み立て・UID 採番・患者/検査の引き継ぎは本体が行う。
   * ⚠ プラグインの格子と元シリーズのスライス位置が一致しなければ**保存しない**
   * （1 枚ずれた SEG は見ないと気付けない）。前景ゼロのセグメントは保存対象から外れる。
   */
  saveSegmentation: (req: PluginSegmentationRequest) => Promise<PluginSegmentationResult>;
  /**
   * 線量分布を **DICOM RTDOSE** として保存する（H23）。
   *
   * <p>**本体が必ず確認ダイアログを出す**（抑止不可）。
   *
   * <p>画素は Float32 [Gy] → uint16 ＋ `DoseGridScaling` に量子化される（相対分解能 1/65535）。
   * `NaN` を含むなら `backgroundGy` が必須（未指定は拒否）。
   * ⚠ 返り値の `warnings` には「出力はしたが DICOM の要求を満たしていない点」が入る。
   * **プラグインはこれを握り潰さないこと**（本体も確認ダイアログで見せる）。
   */
  saveRtDose: (req: PluginRtDoseRequest) => Promise<PluginRtDoseResult>;
  goTo: (tileId: string | undefined, dims: { sliceIndex?: number; c?: number; t?: number }) => void;
  /**
   * **ROI を選択状態にする**（H14）。`null` で解除。`exclusive` 既定 true（他の選択を外す）。
   *
   * <p>ハイライトの実体は本体の選択表示なので、プラグイン独自の強調とずれない。
   */
  selectRoi: (tileId: string | undefined, roiUid: string | null, exclusive?: boolean) => void;
  /**
   * ROI の追加・変更・削除を購読する（H5）。返り値を呼ぶと解除。
   *
   * <p>**何が変わったかは渡さない**（差分を契約にすると本体の内部表現に縛られる）。
   * 通知を受けたら `getRois()` を読み直すこと。ダイアログを閉じるときは必ず解除する。
   */
  subscribeRois: (listener: () => void) => () => void;
  /**
   * **このプラグイン専用の保存領域**を読む（H8）。患者単位・backend 保管。
   * 未保存でもエラーにならず `json: null` が返る。
   * **`available: false` は「読めなかった」であって「空」ではない**（保存してはいけない）。
   *
   * <p>`patientKey` 省略時は対象タイルの患者。プラグイン id は host が入れるので、
   * 別のプラグインの領域には触れない。
   */
  loadStore: (patientKey?: string) => Promise<PluginStoreDoc>;
  /**
   * **このプラグイン専用の保存領域**へ書く（H8）。
   *
   * <p>`version` は `loadStore()` で受け取った値をそのまま返送する規約。別ウィンドウ・別端末が
   * 先に保存していたら `{ ok: false, conflict: true }` が返るので、**読み直して統合してから**
   * 新しい版で再保存すること。単純な上書きは相手の記録を消す
   * （数か月分の評価記録が消えると取り返しがつかない）。
   *
   * <p>初回保存は `version: null`。既に保存があるのに null を送ると衝突として弾かれる
   * （読まずに上書きさせないため）。
   */
  saveStore: (
    json: string,
    opts?: { patientKey?: string; version?: number | null },
  ) => Promise<PluginStoreSaveResult>;
  /** **このプラグイン専用の保存領域**を消す（H8）。他プラグイン・本体の保存には影響しない。 */
  deleteStore: (patientKey?: string) => Promise<boolean>;
  /**
   * **専用ウィンドウを開く**（H30）。本体が窓を開き、**中身の DOM だけ貸す**。
   *
   * <p>同じ文書の中に浮かぶ窓である（OS のウィンドウではない）。別文書にすると
   * `container: HTMLElement` を渡せず、Cornerstone の単一 RenderingEngine 前提も崩れる
   * （`CLAUDE.md` 絶対ルール 1・4）。詳しい理由は `plugins/pluginWindowApi.ts`。
   *
   * <p>タイトルバーには**プラグイン名が必ず出る**。消せない（`fw/subtraction-design.md` §15.8）。
   * 閉じたら本体が後始末する（貸したビューポートも一緒に落ちる）。
   */
  openWindow: (opts?: PluginWindowOptions) => PluginWindowHandle;
  /**
   * **値ボリュームを 2D ビューポートとして表示する**（H31）。W/L・パン/ズーム・スライス送りは
   * 本体の実装がそのまま効く。
   *
   * <p>幾何とメタデータは `referenceTileId` が表示しているシリーズへ委譲するので、
   * 参照線・向きマーカー・座標同期が元シリーズと一致する。
   *
   * <p>🔴 **ボリュームの k と参照シリーズのスライスは 1:1 で対応していること。**
   * 並びが違うと「ずれた絵」ではなく**「もっともらしいが別スライスの絵」**になり、見て気付けない。
   * 対応は呼び出し側が確かめること（`getPixelData` で数枚読み比べれば足りる）。
   *
   * <p>値は**校正済みのまま**扱われる（Modality LUT は恒等）。`pixelCalibration` を通った値を
   * 渡すこと。二重適用すると CT で約 −1024 ずれる。
   */
  mountViewport: (
    el: HTMLElement,
    volume: PluginValueVolume,
    referenceTileId: string | undefined,
    opts?: PluginViewportOptions,
  ) => Promise<PluginViewportHandle | null>;
  /**
   * **値ボリュームを 3D（MIP / MINIP / VR）で表示する**（H32）。
   *
   * <p>🔴 `NaN` は投影の前に潰される（MIP なら最小値、MINIP なら最大値で埋める）。
   * 「データが無い」ところが投影で勝たないようにするため。埋める値は `background` で変えられる。
   */
  mountVolumeView: (
    el: HTMLElement,
    volume: PluginValueVolume,
    opts?: {
      mode?: PluginVolumeViewMode;
      background?: number;
      preset?: string;
      /** 白黒反転（階調のみ。投影は最大値のまま＝MINIP とは別物）。 */
      invert?: boolean;
    },
  ) => Promise<PluginVolumeViewHandle | null>;
  /**
   * **マスクをメッシュ化して測る**（H33）。0=背景 / >0=セグメント番号。
   *
   * <p>セグメントごとに別のメッシュとして測る。**幾何と計測はプラグインに書かせない**
   * ——同じ量を 2 か所で計算すると、食い違ったときにどちらが正しいか言えなくなる（H5 と同じ理由）。
   *
   * <p>🔴 返る体積は 2 種類ある。`voxelVolumeMm3`（数え上げ）と `meshVolumeMm3`
   * （平滑化した曲面）は**一致しない**。どちらが正しいでもないので両方返す。
   */
  measureMask: (mask: PluginMaskInput, opts?: PluginMeshOptions) => PluginMeshMeasurement[];
  /**
   * マスクを面（頂点 LPS mm と三角形）にする。`measureMask` と同じメッシュ化。面が作れなければ null。
   * 返したものは {@link showSurfaceValues}・{@link exportMeshStl} の `mesh` にそのまま渡せる。
   */
  meshFromMask: (mask: PluginMaskInput, opts?: { segment?: number; smoothIterations?: number; passBand?: number }) => { points: Float32Array; triangles: Uint32Array } | null;
  /** 面を OS の保存ダイアログで STL に保存する（患者座標 LPS mm・バイナリ）。取り消しは `{ok:false, canceled:true}`。 */
  exportMeshStl: (spec: import("./pluginMeshExportApi").PluginMeshStlSpec) => Promise<import("../desktopBridge").SaveFileResult>;
  /** 自分が {@link showSurfaceValues} で出した面を外す。外したら true。 */
  removeSurface: (key: string) => boolean;
  /**
   * **ラベルの volume を測る**（H66）。0=背景。ラベルごとの体積（数え上げ）・値の統計（`values.unit` のまま）・
   * 重心（LPS mm）と、指定したスライスでの面積（画素の数え上げ・値の範囲ごとの面積も）を返す。
   * メッシュは作らないので 100 を超えるラベルでも軽い。設計は `fw/ct-quant-design.md` §3。
   *
   * <p>🔴 `values` は H10 で読んだボリュームそのもの。格子（dims・indexToWorld）が合わなければ**例外**
   * （ずれたまま測らない）。前景の無いラベルは返さない。
   */
  measureLabels: (
    labels: PluginLabelInput,
    values: PluginVolume,
    opts?: PluginLabelStatsOptions,
  ) => PluginLabelMeasurement[];
  /**
   * **マスクを 3D 細線化して中心線グラフにする**（H41）。0=背景 / >0=前景。
   *
   * <p>本体の `skeletonize.ts`（Lee-Kashyap-Chu 1994・Fiji と数値一致）と
   * `centerlineGraph.ts`（26 近傍歩行）をそのまま通す。3D 細線化は vtk.js にも
   * cornerstone にも無いので、**各プラグインが自前で書くと実装がアプリ内に増え続ける**
   * （H5 / H33 と同じ理由でここに閉じる）。
   *
   * <p>返る枝は**内部に分岐を持たない**＝1 本の管に対応する。
   * **どの枝がどの血管かは本体が知らない**——選ぶのはプラグインの仕事。
   *
   * <p>🔴 複数のセグメントが入ったマスクを `segment` 無しで渡すと、
   * 別々の構造が 1 本に繋がった骨格ができる。前景が無ければ `null`
   * （空のグラフは返さない＝「何も無かった」と「できなかった」を混ぜない）。
   */
  extractCenterline: (
    mask: PluginMaskInput,
    opts?: PluginCenterlineOptions,
  ) => PluginCenterlineGraph | null;
  /**
   * **折れ線に沿って等間隔の位置と正規直交フレームを作る**（H41）。
   * 中心線に直交する断面を並べる用途（流量計測・CPR・径プロファイル）。
   *
   * <p>補間は本体の `Centerline3D`（centripetal Catmull-Rom ＋ 弧長パラメータ化）。
   * **入力の平滑化はしない**（どれだけ均すかは測る対象で決まるので本体が既定値を選ばない）。
   *
   * <p>🔴 **曲線をはみ出す位置は返さない**。端に丸めて本数を揃えると、呼び出し側は
   * 「等間隔で置けた」と思ったまま重なった断面で積分する（絵は最後までもっともらしい）。
   * 足りないことは戻り値の長さで分かるので、**必ず length を見ること**。
   */
  sampleCenterlineFrames: (
    polylineWorld: readonly Vec3[],
    opts: PluginCurveFrameOptions,
  ) => PluginCurveFrame[];
  /**
   * **中心線に直交する断面でマスクの内腔を測る**（H76・仮番号）。面積・等価径（面積と同じ円の直径）・
   * 最小幅（全方位の最小 Feret 径）を、弧長 `spacingMm` ごとに返す。血管モデル（`registerVesselModel`）の
   * `diameterMm` を作る素材で、`calibration.diameterMethod` は等価径なら `"mask-equivalent-area"`、
   * 最小幅なら `"mask-min-width"`。
   *
   * <p>本体は**幾何だけ**を測る（マスクは 0/1。HU・造影濃度・石灰化・どの枝がどの血管かは解釈しない）。
   * 返るフレームは弧長 0・間隔ごと・終点（最後だけ間隔が短い）。**`positionWorld` をそのまま区間の `points`、
   * `equivalentDiameterMm` を `diameterMm` にすれば 1 点ごとの径になる**（H41 の疎な頂点に径を載せると、
   * 頂点の間は補間されて径の分布が崩れる）。
   * `maxRadiusMm` に既定値は無い（血管の太さは呼び出し側が知っている）。数えるのは**中心を含む 4 連結成分だけ**
   * （隣の血管は混ざらない）。
   *
   * <p>🔴 **測れない断面は null**（0 や近くの別の構造の値で埋めない）: 中心がマスクの外（`centerInMask:false`）、
   * 成分が走査半径の縁に触れた（`touchesBoundary:true`。半径が足りない）、`excludeNear` で外した（`excluded:true`）。
   *
   * <p>🔴 **分岐点の近傍は信頼できない**（他枝の内腔が断面に入る。合成の Y 字〔幹 4.0・枝 3.0 mm〕で、節点をまたぐ経路の
   * 節点付近は +0.5 mm 過大、または走査半径の縁に触れて null になった）。過大になる場合は縁に触れないので自動では検出できない。
   * `excludeNear` に H41 の分岐節点（`degree >= 3`）を渡して外すこと。
   *
   * <p>精度（合成の直円柱、格子の刻み = ボクセル間隔の 1/2 での実測）: 等価径は真値の ±2% 程度
   * （直径 2〜6 mm・ボクセル 0.25〜0.5 mm）。**最小幅は +0.1〜0.35 mm 大きく出る**（セルの角の凸包のため）。
   * どちらもマスクの作り方に依存し、ボクセル間隔より細い血管は測れない。狭窄の評価には等価径を使うこと。
   * 入力が壊れていれば `{ok:false, error}`（黙って空を返さない）。
   */
  measureMaskCrossSections: (
    mask: PluginMaskInput,
    polylineWorld: readonly Vec3[],
    opts: CrossSectionOptions,
  ) => CrossSectionResult;
  /**
   * **中心線グラフ（H41）を根から木に向き付ける**（H77・仮番号）。枝ごとに点列を根→先の向きにそろえ、
   * `parentId`（根の側でつながる区間。根の区間は null）を付ける。出力の `segments` に `diameterMm` を足せば
   * そのまま `registerVesselModel` の区間になる。
   *
   * <p>根は**端点（degree 1）の節点**。木でない（ループ・多重辺・非連結）・根が無い・根が端点でない場合は
   * `{ok:false, error}`。どの端点が根（大動脈側など）かはプラグインが決める。
   */
  orientCenterlineGraph: (graph: PluginCenterlineGraph, rootNodeId: number) => OrientResult;
  /**
   * **中心線を渡して、本体の Curved MPR 窓を開く**（H73）。渡すのは制御点（患者 LPS mm・2 点以上）と
   * 見え方のオプションだけで、再構成・表示・保存は本体が行う（プラグインに CPR を書かせない）。
   * 窓には「プラグイン <名前> が指定した中心線」の札が出る（出所は host が入れる）。
   * 窓が既に開いていれば、その窓の中心線が置き換わる。
   *
   * <p>🔴 戻り値は**検証と起動要求まで**（点が 2 点未満・非有限・同一点・開いていないシリーズは
   * `ok:false` で窓を開かない）。窓は非同期に開くので、ボリュームの範囲外の点は戻り値では返せず、
   * 窓の警告として出る（範囲外を 0 で埋めた絵を正常として出さない）。
   * `options.frameMode` の省略時は `ROTATION_MINIMIZING`（血管向け）。
   */
  openCurvedMpr: (spec: PluginCurvedMprSpec) => Promise<PluginCurvedMprResult>;
  /**
   * **視点とクリップ面を指定して、本体の 3D ビューアを開く**（**次の本体の版以降**）。渡すのは患者座標（LPS mm）の
   * 視線・上・注視点とクリップ面だけで、描画・操作・計測は本体が行う（プラグインに 3D の幾何を書かせない）。
   * 3D 窓には「プラグイン <名前> の視点: <title>」の札と［指定に戻す］が出る（出所は host が入れる）。
   * 窓が既に開いていて同じシリーズなら、**画面を読み直さず**視点と札だけが変わる（置いた計測・メッシュは残る）。
   * 別のシリーズなら、従来どおり読み直す。利用者はその後ドラッグで自由に回せる（視点は固定されない）。
   *
   * <p>規約: **画面右 = 視線 × 上**（右手系）。`up` は視線に直交でなくてよく、本体が直交化して `applied.up` に返す
   * （視線と平行なら拒否）。クリップ面は **法線の向く側を残す**（最大 6 枚、`[]` で全部消す、省略は変えない）。
   * `mode` は VR / MIP / MINIP（ORTHO・SLAB は視点の意味が変わるので不可）。
   *
   * <p>🔴 戻り値は**検証と起動要求まで**（開いていない・一時・連結のシリーズ、視線 0、上が視線と平行、法線 0、
   * 面が 7 枚以上、不正な `mode` などは `ok:false` で窓を開かない）。窓は非同期に開くので、描けたかどうかは分からない。
   * `applied` は検証・正規化した値。シネマティック（パストレーサ）の表示中はクリップ面を表示できない（札に出る）。
   */
  openViewer3d: (spec: PluginViewer3dSpec) => Promise<PluginViewer3dResult>;
  /**
   * **頂点ごとの値つきのメッシュを、3D 窓の物体として出す**（**次の本体の版以降**）。骨の厚さ・線量・誤差など、
   * プラグインが計算した値を表面の色（赤＝範囲の下端 → 青＝上端、値なしはグレー）で見せる。
   * `values` に `"image"` を渡すと、表示中の画像の値を頂点で読んで貼る（本体の［値（画像）］と同じ）。
   *
   * <p>🔴 戻りは**検証と起動要求まで**（頂点数と値の数の不一致・範囲外の頂点番号・非有限・有限値なし・範囲が退化・
   * 上限超え（頂点 1,000,000・三角形 2,000,000）・開いていないシリーズは `ok:false` で何も出さない）。同じ `key` は置き換える。
   * 出自（プラグイン名・版）と `disclaimer` は本体がそのまま凡例の脇に出す。物体は「埋め込み（クリップ）」にできない
   * （切り口の頂点に値が無いため）。メッシュは保存されない（セッションの間だけ）。
   */
  showSurfaceValues: (spec: PluginSurfaceValuesSpec) => Promise<PluginSurfaceValuesResult>;
  /**
   * **線の束を、3D 窓の物体として出す**（**次の本体の版以降**）。線維の追跡結果のような、点をつないだ線の集まりを、
   * 画像の 3 断面と重ねて見せる。線は線のまま描く（管にしない）。色は `"direction"`（線の向き。左右＝赤・前後＝緑・頭足＝青）か、
   * 点ごとの RGB。線を**初めて**足したとき、3D 窓は `view`（既定 `"ortho"`＝3 断面）へ切り替わる（置き換えでは変えない）。
   *
   * <p>🔴 戻りは**検証と起動要求まで**（offsets の形の誤り・2 点未満の線・非有限の座標・色の数の不一致・
   * 上限超え（点 2,000,000・線 200,000）・開いていないシリーズは `ok:false` で何も出さない）。同じ `key` は置き換える。
   * 出自（プラグイン名・版）と `disclaimer` は本体がそのまま物体の詳細に出す。線の束は「埋め込み（クリップ）」にできず、
   * 表面の機能（値の色分け・STL・体積・点の指定）の対象にならない。保存されない（セッションの間だけ）。
   * シネマティック（パストレーサ）の表示中は見えない。
   */
  showLines: (spec: PluginLinesSpec) => Promise<PluginLinesResult>;
  /**
   * **プラグインが計算した値の画像を、2D ビューアの普通のタイルとして開く**（**次の本体の版以降**）。
   * ADC・cDWI のような float のボリュームを、**マップを C 次元にして 1 枚のタイル**に出す。
   * W/L・ズーム・プローブ・ROI・値の読み取りなど通常のシリーズビューの道具がそのまま効く。
   *
   * <p>🔴 **保管庫には保存されない一時シリーズ**（見出しに「（未保存）」）。その上の ROI も保存されない。
   * 3D・MPR・Slicer などの単一シリーズ前提の操作は本体が止め、他のプラグインの `getTargets()` の
   * 既定の対象にも入らない（`tileId` を明示すれば `getRois`・`getPixelData` で読める）。
   * 一時タイルを参照にした保存系の host API は `transient-reference` で拒否される。
   *
   * <p>失敗は理由つきの例外（参照を解決できない・マップが無い・スライス数の不一致・窓が無い・
   * マップ間で `dims` が違う）。出所（プラグイン名）は本体が入れる。
   */
  openTransientSeries: (spec: PluginTransientSeriesSpec) => Promise<PluginTransientSeriesHandle>;
  /**
   * **シリーズビューパネルをそのまま貸す**（H34）。W/L バー・スライダ・ThickSlab・参照線・
   * 計測・シネ、そして**フュージョン重畳**が丸ごと付いてくる。
   *
   * <p>H31（ビューポートを素で貸す）との使い分け:
   * **保管庫にある実シリーズはこちら**、プラグインが計算した値ボリュームは H31。
   * `SeriesViewer` は `instances` を受け取る作りなので、値ボリュームはここには載らない。
   *
   * <p>`fusion.transform` には `registerVolumes`（H21）が返した `transform` をそのまま渡す
   * （**中身を見ない**）。位置合わせの結果がそのまま重畳に反映される。
   *
   * <p>⚠️ 渡した要素の中身は**本体が管理する**（React ルートを張る）。プラグイン側から
   * 子要素を触らないこと。`destroy()` で返す。
   */
  mountSeriesPanel: (
    el: HTMLElement,
    series: PluginSeriesRef,
    opts?: PluginSeriesPanelOptions,
  ) => Promise<PluginSeriesPanelHandle | null>;
}

/** MainScreen 系プラグイン（mainscreen.menu）に渡すコンテキスト。 */
export interface MainScreenPluginHost extends PluginHostBase {
  surface: "mainscreen.menu";
  /** 選択中スタディの UID（未選択なら null）。 */
  selectedStudyUid: string | null;
  /**
   * **専用ウィンドウを開く**（H42。2D ビューアの H30 と同じ）。メイン画面の上に浮かぶ窓で、
   * タイトルバーにプラグイン名が必ず出る。
   */
  openWindow: (opts?: PluginWindowOptions) => PluginWindowHandle;
  /**
   * **このプラグイン専用の保存領域**を読む（H42。2D ビューアの H8 と同じ規則）。
   * メイン画面には「表示中の患者」が無いので、**`patientKey` は必須**（`db.searchPatients` で得る）。
   */
  loadStore: (patientKey: string) => Promise<PluginStoreDoc>;
  /** 保存領域へ書く（H42。`version` の規約は H8 と同じ）。`patientKey` は必須。 */
  saveStore: (json: string, opts: { patientKey: string; version?: number | null }) => Promise<PluginStoreSaveResult>;
  /** 保存領域を消す（H42）。`patientKey` は必須。 */
  deleteStore: (patientKey: string) => Promise<boolean>;
  /**
   * シリーズ 1 本をボリュームとして読む（H10 と同じ実装・**次の本体の版以降**。古い本体には無いので、在るかを確かめて使う）。
   * メイン画面には開いているタイルが無いので、🔴 **`ref.studyUid` は必須**（無ければ `null`）。
   */
  loadVolume: (ref: PluginSeriesRef, onProgress?: (loaded: number, total: number) => void) => Promise<PluginVolume | null>;
  /** 読み込み前の大きさの見積り（H10 と同じ・**次の本体の版以降**）。`ref.studyUid` は必須。 */
  estimateVolume: (ref: PluginSeriesRef) => Promise<PluginVolumeEstimate | null>;
  /** マスクを 3D 細線化して中心線グラフにする（H41 と同じ・**次の本体の版以降**）。 */
  extractCenterline: (mask: PluginMaskInput, opts?: PluginCenterlineOptions) => PluginCenterlineGraph | null;
}

/** {@link Viewer2DPluginHost.openTransientSeries} の引数。**次の本体の版以降**。 */
export interface PluginTransientSeriesSpec {
  /** タイルの見出しに出す名前（本体が「[Plugin <名前>] <label>（未保存）」の形にする）。 */
  label: string;
  /** 幾何（スライス数・位置・向き）を借りるタイル。省略時は対象の先頭タイル。 */
  referenceTileId?: string;
  /**
   * 表示するマップ（ADC・cDWI など）。**C 次元に並ぶ**（スライダーでマップを切り替える）。
   * 全マップのスライス数は参照タイルのスタックと 1:1 で、`dims` は互いに等しいこと。
   * `window` は必須（無いと元の画像の窓が当たって何も見えない）。
   */
  maps: Array<{
    name: string;
    volume: PluginValueVolume;
    window: { center: number; width: number };
    /** 本体の LUT 名（例 "Hot_Iron"）。省略/null はグレースケール。 */
    colormap?: string | null;
  }>;
  /** 最初に出すマップ（C）。既定 0。 */
  initialC?: number;
  /** 最初に出すスライス（Z）。 */
  initialZ?: number;
  /** 画像の右側に値のスケールバーを出す。既定 true。 */
  scaleBar?: boolean;
}

/** {@link Viewer2DPluginHost.openTransientSeries} の戻り。タイルを閉じる・見え方を変える・状態を聞く。**次の本体の版以降**。 */
export interface PluginTransientSeriesHandle {
  readonly tileId: string;
  /** タイルが閉じたら true（× ・患者を閉じる・`close()` のどれでも）。 */
  readonly closed: boolean;
  /** マップ `c` の窓・カラーマップを変える。表示中のマップなら即反映する。 */
  setMapDisplay(
    c: number,
    d: { window?: { center: number; width: number }; colormap?: string | null },
  ): void;
  /** 表示中の C・Z が変わったとき。戻り値は購読解除。 */
  onDimChange(fn: (d: { c: number; z: number }) => void): () => void;
  /** タイルが閉じたとき（1 度だけ）。 */
  onClose(fn: () => void): void;
  /** 一時タイルを閉じる。 */
  close(): void;
}

export type PluginHost = Viewer2DPluginHost | MainScreenPluginHost;

/** ユニオンの各枝に Omit を配る（`Omit<A|B, K>` は共通項しか残らないため）。 */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/**
 * `host.plugins.listServices` の 1 件。`compatible: false` のときは理由（`reason`）が入り、呼んでも失敗する
 * （`contract-mismatch`。モデルの確認が理由なら `model-not-confirmed`）。
 */
export interface PluginServiceListing {
  pluginId: string;
  pluginName: string;
  pluginVersion: string;
  service: string;
  capability: string;
  contract: string;
  effect: "read" | "display" | "write";
  description: string;
  /** 呼べるか。契約・版の範囲に加え、「確認済みだけ使う」がオンで使えるモデルが無いときも false。 */
  compatible: boolean;
  reason?: string;
  /** この能力で使うと申告されたモデルと確認状態。申告が無ければ付かない。 */
  models?: PluginServiceModel[];
}

/** {@link PluginServiceListing.models} の 1 件。`selectable: false` は「確認済みだけ使う」で使えないモデル。 */
export interface PluginServiceModel {
  modelId: string;
  name: string;
  version: string;
  status: "CONFIRMED" | "NONCOMMERCIAL" | "UNCONFIRMED";
  selectable: boolean;
}

export interface PluginCallOptions {
  /** 実行待ちの上限（ミリ秒）。宣言した `timeoutSec` より長くはできない。 */
  timeoutMs?: number;
}

export type PluginCallOutcome =
  | { ok: true; data: unknown; provider: { pluginId: string; pluginVersion: string; service: string; capability: string; contract: string } }
  | { ok: false; error: string; message: string };

/** `host.readTags()` の指定。 */
export interface PluginTagQuery {
  studyInstanceUID: string;
  seriesInstanceUID: string;
  sopInstanceUID: string;
  /** 属性のキーワードか、8 桁の番号（括弧とカンマは付けてもよい）。 */
  tags: string[];
}

/** `host.readTags()` の結果。キーは指定したとおりの文字列。 */
export interface PluginTagResult {
  /** 複数の値は `\` で区切った 1 つの文字列。 */
  values: Record<string, { vr: string; value: string }>;
  /** 画像に無かった指定。 */
  missing: string[];
  /** 返さない属性だった指定。 */
  refused: string[];
}

/**
 * 各画面の `makeHost` が組み立てる部分。**`ai` / `file` は含まない。**
 *
 * <p>この 2 つはマニフェスト（＝権限宣言）と結び付いていなければ意味を成さないので、
 * `launchPlugin` が一箇所で注入する。呼び出し側に作らせると、マニフェストの渡し忘れが
 * そのまま権限チェックの素通りになる。
 */
export type PluginHostSeed = DistributiveOmit<
  PluginHost,
  "ai" | "file" | "runBackendJob" | "db" | "video" | "apiBase" | "compute" | "inference" | "models" | "findings" | "storage" | "microscopy" | "cache" | "nifti" | "renderPdf" | "net" | "secrets" | "findStudies" | "findSeries" | "readTags" | "loadSettings" | "saveSettings" | "plugins" | "listRtDoses" | "loadRtDose" | "computeGamma" | "compareRoiValues" | "measureRoisAcrossSeries" | "saveVolumeSeries" | "saveAnnotationState" | "reslice" | "saveReslice" | "openReslice" | "getGeometryObjects" | "proposeGeometryObjects" | "withdrawGeometryProposals" | "subscribeGeometryObjects" | "measureGeometry"
>;

/**
 * プラグイン UI バンドル（ES モジュール）が公開する契約。
 * `export function activate(host) {}` または default export で `{ activate }`。
 */
export interface PluginModule {
  activate(host: PluginHost): void | Promise<void>;
  /**
   * AI アシスタントから呼ばれるツールの実装（`plugin.json` の `aiTools` と同じ名前）。2D 窓が呼び出し時にだけ読み込み、
   * `activate` は呼ばない。引数は宣言した仕様で検証済み。戻り値は JSON にできる値（4 KB を超える分は切り捨てられ、
   * 外部の AI へ渡るときは利用者の確認が入る）。宣言した `effect` を超える `host` の呼び出し（`read` / `display` のツールが書き込み系に
   * 触れる）は `effect-violation` で止まる（`hostEffects.ts`）。
   */
  aiTools?: Record<string, (args: Record<string, unknown>, host: PluginHost) => unknown | Promise<unknown>>;
  /**
   * H80: 他のプラグインから呼ばれるサービスの実装（`plugin.json` の `services` と同じ名前）。呼び出し時にだけ読み込み、
   * `activate` は呼ばない。引数は宣言した仕様で検証済み。戻り値は JSON にできる値（1 MB まで）。宣言した `effect` を超える
   * `host` の呼び出しは `effect-violation` で止まる。
   */
  services?: Record<string, (args: Record<string, unknown>, host: PluginHost) => unknown | Promise<unknown>>;
}

/** H68 の 1 チャネル。`spec` は本体の Raw の読み方（`RawSpec`）と同じ。画素間隔は mm。 */
export interface PluginMicroscopyChannel {
  /** そのプラグインの一時フォルダの下の画素ファイル。取り込んだら本体が消す。 */
  path: string;
  spec: {
    width: number;
    height: number;
    slices: number;
    phases: number;
    type: "uint8" | "int8" | "uint16" | "int16" | "uint32" | "int32" | "float32" | "float64";
    byteOrder: "little" | "big";
    offset: number;
    /** [x, y, z] mm */
    spacing: [number, number, number];
    orientation?: "axial";
  };
  channelName?: string;
  /** 照明の波長 nm。分からなければ省く（入れずに「不明」と記録される）。 */
  wavelengthNm?: number | null;
}

export interface PluginMicroscopyImportRequest {
  /** 元のファイル名（確認画面と画像の記録に出る）。 */
  sourceName: string;
  /** 例: "Zeiss LSM" / "Bio-Rad PIC" */
  sourceFormat: string;
  patient: { patientId: string; patientName?: string; birthDate?: string; sex?: string };
  studyDescription?: string;
  /** 省略で SCT 91723000 "Anatomical Structure"。 */
  anatomy?: { value: string; scheme: string; meaning: string } | null;
  /** FLUORESCENCE（既定）/ REFLECTANCE */
  confocalMode?: "FLUORESCENCE" | "REFLECTANCE";
  channels: PluginMicroscopyChannel[];
}

export interface PluginMicroscopyImported {
  seriesInstanceUid: string;
  channelName: string;
  frames: number;
}

/** H78: 書き出す 1 シリーズ。 */
export interface PluginNiftiExportRequest {
  studyUid: string;
  seriesUid: string;
}

export type PluginNiftiExportOutcome =
  | {
      ok: true;
      /** 書き出した .nii.gz の絶対パス（そのプラグインの一時フォルダの下）。 */
      path: string;
      bytes: number;
      /** 書き出したインスタンス数（4D は位置×時相）。 */
      slices: number;
      /** 時相の数（3D は 1）。 */
      frames: number;
      /** 時相の間隔（秒）。決まらないとき（不明・不均一）と 3D は null（推測の値は返さない）。 */
      timeStepSec: number | null;
    }
  | { ok: false; error: string };

/** H79: 取り込む NIfTI。 */
export interface PluginNiftiImportRequest {
  /** プラグインの一時フォルダの下の .nii / .nii.gz（.hdr/.img の対も可）。 */
  path: string;
  /** サイドカー JSON（任意。同じ一時フォルダの下）。 */
  sidecar?: string;
  /** 元のファイル名（確認画面に出る）。 */
  sourceName?: string;
  patient: { patientId: string; patientName?: string; birthDate?: string; sex?: string };
  /** 既定は MR。 */
  modality?: string;
  studyDescription?: string;
  seriesDescription?: string;
  seriesNumber?: number;
  /** 既存の検査に足すとき。 */
  studyInstanceUid?: string;
  /** 値の単位（UCUM のコード・16 文字以内。省略・"1" は単位なし）。 */
  valueUnit?: string;
}

export type PluginNiftiImportOutcome =
  | {
      ok: true;
      studyInstanceUid: string;
      seriesInstanceUid: string;
      slices: number;
      phases: number;
      /** 向きが NIfTI に無く、本体が合成した（患者座標の向きは保証されない）。 */
      geometrySynthesized: boolean;
    }
  | { ok: false; error?: string; cancelled?: boolean };

/** 途中で失敗しても、取り込めた分は `imported` に入る。 */
export type PluginMicroscopyImportOutcome =
  | { ok: true; studyInstanceUid?: string; imported: PluginMicroscopyImported[] }
  | { ok: false; error?: string; cancelled?: boolean; studyInstanceUid?: string; imported: PluginMicroscopyImported[] };
