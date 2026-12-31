/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { FindingsButton } from "../aifinding/FindingsButton";
import { useFindingsUi } from "../aifinding/findingsUiStore";
import BrushSizeField from "./BrushSizeField";
import type { BrushBounds } from "../viewer/brushSize";
import { cloneElement } from "react";
import { useI18n } from "../i18n/i18n";
import { ToolbarCustomizeDialog } from "../toolbar/ToolbarCustomizeDialog";
import { useToolbarPrefs, visibleEntries } from "../toolbar/toolbarConfig";
import { wlChoices, type WlContext } from "./wlChoices";
import type { WlPreset } from "./wlPresets";
import { useWlPresets } from "./wlPresetStore";
import { TOOL_IDS } from "../viewer/toolIds";
import { type SortMode } from "../viewer/seriesSort";
import type { SlabProjection } from "../viewer/slabPresets";
import { type ViewerDerivedSeriesRequest, type ViewerDerivedSeriesResult, type ViewerOverlay, type ViewerPixelDataOptions, type ViewerPdfDocumentRequest, type ViewerSrRequest, type ViewerSrResult, type ViewerTarget, type ViewerAngioReportRequest, type ViewerPresentationStateRequest, type ViewerTilePixelData, type ViewerTileSpatialCalibration, type ViewerTileXaState, type ViewerTileXaCine, type ViewerTileXaGeometry, type ViewerTileRoi, type ViewerTileSegment, type ViewerTileViewState, ViewerLabelVolume, ViewerLabelVolumeResult } from "../viewer/viewerCommands";
import type { PluginSegmentMask } from "../viewer/segmentMask";
import type { PluginRoi3d } from "../viewer/roiRead3d";
import type { PluginAnalysisInput } from "../report/analysisResults";
import type {
  PluginRegistrationRequest,
  PluginRegistrationResult,
  PluginSeriesRef,
  PluginSeriesPanelHandle,
  PluginSeriesPanelOptions,
  PluginVolume,
  PluginVolumeEstimate,
  PluginProjectedPoint,
  PluginVolumeGrid,
  PluginSegmentationRequest,
  PluginSegmentationResult,
  PluginRtDoseRequest,
  PluginRtDoseResult,
} from "../plugins/pluginTypes";
import type { PluginCurvedMprResult, PluginCurvedMprSpec } from "../plugins/pluginCurvedMprApi";
import type { PluginViewer3dResult, PluginViewer3dSpec } from "../plugins/pluginViewer3dApi";
import type { PluginTransientSeriesHandle, PluginTransientSeriesSpec } from "../plugins/pluginTypes";
import { ToolIcon } from "../icons/ToolIcon";
import { OverflowRow } from "../viewer/OverflowRow";
import { UI_ICON_FILES } from "../icons/toolIcons";

// アクティブ（青背景）時に黒アイコンが埋もれないよう白へ反転させる。
const activeIcon: React.CSSProperties = { filter: "invert(1) brightness(2)" };

/** メニュー/ツールバー共通のアクション。対象は「選択タイル→無ければ全タイル」（TileGrid 側で解決）。 */
export interface ViewerActions {
  fit(): void;
  reset(): void;
  rotate90(): void;
  flipH(): void;
  flipV(): void;
  invert(): void;
  undo(): void;
  redo(): void;
  /** W/L プリセット適用。 */
  setWindowLevel(center: number, width: number): void;
  /** DICOM 既定ウィンドウに戻す。 */
  resetWindow(): void;
  /**
   * 対象タイル（選択→無ければ全）の「いま何を表示しているか」を返す**問い合わせ**。
   * プラグイン host API の H1（fw/plugin-architecture.md §7）。命令系と対象の定義を揃えてある。
   */
  getTargets(): ViewerTarget[];
  /** 対象タイルの表示状態を返す問い合わせ（H2）。tileId 省略時は対象の先頭。無ければ null。 */
  getViewState(tileId?: string): ViewerTileViewState | null;
  /** 対象タイルのスライス 1 枚の校正済み画素（H3）。tileId 省略時は対象の先頭。無ければ null。 */
  getPixelData(tileId?: string, opts?: ViewerPixelDataOptions): Promise<ViewerTilePixelData | null>;
  /**
   * 対象タイルの空間校正と**その出自**（H35）。XA / XRF 以外・解決不能なら null。
   * 数値だけでは「近似か実測か未校正か」が伝わらないので、出自と警告ごと渡す。
   */
  getSpatialCalibration(tileId?: string): ViewerTileSpatialCalibration | null;
  /** 対象タイルの XA 表示状態（DSA・フレーム軸）（H36）。XA / XRF でなければ null。 */
  getXaState(tileId?: string): ViewerTileXaState | null;
  getXaCine(tileId?: string): ViewerTileXaCine | null;
  /** アンギオ解析のレポート出力で受け付ける拡張の一覧（`getAngioReportFeatures`）。 */
  getAngioReportFeatures(): string[];
  /** 対象タイルの XA 投影幾何（H41）。XA / XRF でなければ null。 */
  getXaGeometry(tileId?: string): ViewerTileXaGeometry | null;
  /**
   * 対象タイルが表示しているスタックの imageId を z 昇順で返す（H31 の幾何委譲先）。
   * タイルが無ければ null。**空配列と null を混ぜない**（「無い」と「0 枚」は別）。
   */
  getStackImageIds(tileId?: string): string[] | null;
  /** シリーズビューパネルを貸す（H34）。実装は `plugins/pluginSeriesPanelApi.tsx`。 */
  mountSeriesPanel(
    el: HTMLElement,
    series: PluginSeriesRef,
    opts?: PluginSeriesPanelOptions,
  ): Promise<PluginSeriesPanelHandle | null>;
  /**
   * 対象タイルに乗っている ROI（計測・幾何注釈）を読む問い合わせ（H5）。
   * tileId 省略時は**対象タイル全部**（ベースラインと追跡を並べて開いている場合に両方読めるよう）。
   */
  getRois(tileId?: string): ViewerTileRoi[];
  /** ラベルマップ（Wand・ブラシ）のセグメントの一覧（H80）。tileId 省略時は対象タイル全部。 */
  listSegments(tileId?: string): ViewerTileSegment[];
  /** 1 セグメントのマスク（H81）。見つからなければ null。 */
  loadSegmentMask(tileId: string | undefined, segmentationId: string, segmentIndex: number): Promise<PluginSegmentMask | null>;
  subscribeSegments(listener: () => void): () => void;
  getRois3d(): PluginRoi3d[];
  subscribeRois3d(listener: () => void): () => void;
  /**
   * **シリーズ 1 本をボリュームとして読む**（H10）。校正済み値＋患者 LPS の幾何。
   * 開いていないシリーズも読める（`studyUid` 省略時は開いているタイルから解決）。
   */
  loadVolume(
    ref: PluginSeriesRef,
    onProgress?: (loaded: number, total: number) => void,
  ): Promise<PluginVolume | null>;
  /** 読み込み前の大きさの見積り（H10）。 */
  estimateVolume(ref: PluginSeriesRef): Promise<PluginVolumeEstimate | null>;
  /** 開いていない XA シリーズの幾何・フレーム数（H42）。 */
  readXaSeries(ref: PluginSeriesRef): Promise<import("../plugins/pluginXaSeriesApi").PluginXaSeriesInfo | null>;
  /** 開いていない XA シリーズの 1 フレーム（H42）。 */
  readXaSeriesFrame(
    ref: PluginSeriesRef,
    frameIndex: number,
  ): Promise<import("../plugins/pluginXaSeriesApi").PluginXaSeriesFrame | null>;
  /** **位置合わせを実行する**（H21）。本体の検証済み実装をそのまま使う。 */
  registerVolumes(
    req: PluginRegistrationRequest,
    onProgress?: (fraction: number, stage: string) => void,
  ): Promise<PluginRegistrationResult | null>;
  /** 位置合わせの結果でリサンプルする（H21）。範囲外は NaN。 */
  resampleVolume(source: PluginVolume, transform: unknown | null, target: PluginVolumeGrid): PluginVolume;
  /** 位置合わせの結果で患者 LPS の点列を写す（H82）。fixed→moving。 */
  projectPoints(
    transform: unknown | null,
    points: ReadonlyArray<readonly [number, number, number]>,
    target?: PluginVolumeGrid,
  ): PluginProjectedPoint[];
  /**
   * **表示位置を移動する**（H14）。結果の行から該当スライスへ飛ぶ用途。
   * 範囲外は端に丸める。読み出し（getPixelData）とは別にしてある。
   */
  goTo(tileId: string | undefined, dims: { sliceIndex?: number; c?: number; t?: number }): void;
  /** **ROI を選択状態にする**（H14）。`null` で解除。ハイライトの実体は本体の選択表示。 */
  selectRoi(tileId: string | undefined, roiUid: string | null, exclusive?: boolean): void;
  /** ROI に紐付くプラグイン属性を読む（H5）。 */
  getRoiMeta(roiUid: string, pluginId: string): Record<string, string>;
  /** ROI に紐付くプラグイン属性を書く（H5）。ROI が無ければ false。 */
  setRoiMeta(roiUid: string, pluginId: string, patch: Record<string, string>): boolean;
  /** プラグインが ROI（楕円・矩形）を表示中のスライスへ作る。`tileId` 省略時は対象タイルの先頭。`pluginId` / `pluginName` は host が入れる。 */
  createRoi(tileId: string | undefined, by: { pluginId: string; pluginName: string }, req: import("../viewer/roiCreate").CreateRoiRequest): { ok: true; roiUid: string; centerLps: [number, number, number] } | { ok: false; reason: import("../viewer/roiCreate").CreateRoiFailure };
  /** そのプラグインが作った ROI だけを消す（出自の印が一致するときだけ）。 */
  removeCreatedRoi(roiUid: string, pluginId: string): boolean;
  proposeRois(
    tileId: string | undefined,
    by: { pluginId: string; pluginName: string; version: string },
    rois: import("../viewer/roiProposal").RoiProposal[],
  ): Promise<{ ok: boolean; roiUids?: (string | null)[]; rejected?: { index: number; reason: string }[]; error?: string }>;
  withdrawRoiProposals(roiUids: string[], pluginId: string): number;
  removeLabelVolume(segmentationId: string, pluginId: string): boolean;
  /**
   * ROI の追加・変更・削除を購読する（H5）。返り値で解除。
   * 通知はまとめられる（**何が変わったかは渡さない**ので、受け取ったら `getRois()` を読み直す）。
   */
  subscribeRois(listener: () => void): () => void;
  /** 値マップを対象タイルの表示中スライスへ重ねる（H4a）。tileId 省略時は対象の先頭。 */
  showOverlay(tileId: string | undefined, overlay: ViewerOverlay): boolean;
  /** プラグインオーバーレイを消す。tileId 省略時は対象タイル全部。 */
  clearOverlay(tileId?: string): void;
  /** ラベルの volume を対象タイルの Mask として読み込む（H65）。tileId 省略時は対象の先頭。 */
  showLabelVolume(tileId: string | undefined, req: ViewerLabelVolume, producer: { id: string; name: string }): Promise<ViewerLabelVolumeResult>;
  /**
   * プラグインの出力を派生シリーズとして保存する（H4b）。**確認ダイアログを必ず挟む**
   * （抑止不可。ユーザーが拒否したら `cancelled: true`）。
   */
  saveDerivedSeries(
    tileId: string | undefined,
    req: ViewerDerivedSeriesRequest,
    producer: { id: string; name: string; version: string },
  ): Promise<ViewerDerivedSeriesResult>;
  /**
   * 計測を DICOM SR（構造化レポート）として保存する（H9）。**確認ダイアログを必ず挟む**
   * （抑止不可。ユーザーが拒否したら `cancelled: true`）。
   */
  saveStructuredReport(
    tileId: string | undefined,
    req: ViewerSrRequest,
    producer: { id: string; name: string; version: string },
  ): Promise<ViewerSrResult>;
  /** PDF の文書を Encapsulated PDF として保存する。**確認ダイアログを必ず挟む**（抑止不可）。 */
  saveEncapsulatedPdf(
    tileId: string | undefined,
    req: ViewerPdfDocumentRequest,
    producer: { id: string; name: string; version: string },
  ): Promise<ViewerSrResult>;
  /**
   * アンギオ解析の結果を**本体と同じ SR** で保存する（H37）。確認ダイアログは抑止不可。
   * スタディは本体が入れ、参照 SOP が開いている並びに無ければ拒否する。
   */
  saveAngioReport(
    tileId: string | undefined,
    req: ViewerAngioReportRequest,
    producer: { id: string; name: string; version: string },
  ): Promise<ViewerSrResult>;
  /**
   * 表示状態（XA GSPS）を**本体と同じ器**で保存する（H38）。確認ダイアログは抑止不可。
   * スタディは本体が入れ、参照 SOP が開いている並びに無ければ拒否する。
   */
  savePresentationState(
    tileId: string | undefined,
    req: ViewerPresentationStateRequest,
    producer: { id: string; name: string; version: string },
  ): Promise<ViewerSrResult>;
  /**
   * 解析結果をレポートの登録簿へ積む（H39）。**DICOM は書かない**ので確認は出さない
   * （レポートへ差し込むのは利用者の操作）。
   */
  publishAnalysisResult(
    tileId: string | undefined,
    input: PluginAnalysisInput,
    producer: { id: string; name: string; version: string },
  ): { ok: boolean; error?: string };
  /**
   * マスクを DICOM SEG として保存する（H22）。**確認ダイアログを必ず挟む**（抑止不可）。
   * 格子が元シリーズと一致しなければ保存しない。
   */
  saveSegmentation(
    req: PluginSegmentationRequest,
    producer: { id: string; name: string; version: string },
  ): Promise<PluginSegmentationResult>;
  /**
   * 線量分布を DICOM RTDOSE として保存する（H23）。**確認ダイアログを必ず挟む**（抑止不可）。
   * DICOM の要求を満たせない点は `warnings` として返し、ダイアログでも見せる。
   */
  saveRtDose(
    req: PluginRtDoseRequest,
    producer: { id: string; name: string; version: string },
  ): Promise<PluginRtDoseResult>;
  /** W/L プリセット編集ダイアログを開く。 */
  editPresets(): void;
  /** プリセットを当てる（値が未設定なら知らせる）。 */
  applyWlPreset(preset: WlPreset): void;
  /** 対象タイルの表示中の画像の DICOM の窓（0 始まり）を当てる。 */
  applyDicomWindow(index: number): void;
  /** Z 並べ替え（InstanceNumber / IPP, 昇順・降順）。対象タイルのシリーズに適用。 */
  sort(mode: SortMode): void;
  /** Slab 投影（ThickSlab の MIP/MinIP/AvgIP）。null で OFF。対象タイルのシリーズに適用。 */
  setSlab(projection: SlabProjection | null): void;
  /** 左ドラッグの操作/計測/ブラシツールを切替（全タイルに適用＝グローバルなツールモード）。 */
  setTool(toolName: string): void;
  /** ROI ブラシ径(px)。 */
  /** ブラシの直径（mm。画素間隔の無い画像は画素）。 */
  setBrushSize(diameter: number): void;
  /** 対象タイルの画像で使える直径の範囲。画像が無ければ null。 */
  getBrushBounds(): BrushBounds | null;
  /** 2D Wand のトレランス（シード輝度からの許容差）。 */
  setWandTolerance(tol: number): void;
  /** ROI（面・線・点）を全消去（対象タイル）。計測は残す。 */
  clearRois(): void;
  /** 計測（Length / Bidirectional / Angle / Cobb / Probe）を全消去（対象タイル）。ROI は残す。 */
  clearMeasurements(): void;
  /** 計測を ROI に変える（Length → 線 ROI、Probe → 点 ROI）。元の計測は消える。 */
  convertMeasureToRoi(measureUid: string): void;
  /**
   * 選択中（または指定）の ROI をアプリ内クリップボードへ取る。
   *
   * <p>⚠ **プラグインには出していない**（`plugins/pluginTypes.ts` に対応する口を作らないこと）。
   * ROI は読影医の計測なので、プラグインが書き換えられないという既存の方針を崩さない。
   */
  copyRoi(roiUid?: string): void;
  /** クリップボードの ROI を**現在表示中のスライス**へ貼る（面内の同じ位置）。 */
  pasteRoi(): void;
  /** ROI をその場で複製する（クリップボードの中身は変えない）。 */
  duplicateRoi(roiUid: string): void;
  /** ROI を別シリーズ（同じ患者の別タイル）へ患者座標で写す。宛先の選択ダイアログを開く。 */
  transferRoi(roiUid: string): void;
  /**
   * **選択中の ROI** にスプライン Fit を適用/解除する（ポリゴン系のみ。複数可）。
   * 描画モードではないので ROI Tools 側に置いている。
   */
  splineFitSelection(): void;
  /** 選択中の面 ROI（2 つ以上）の間のスライスへ、形状補間で ROI を作る。 */
  interpolateRois(): void;
  /** 選択中の開いたポリゴンライン 2 本を 1 本につなぐ。 */
  joinPolylines(): void;
  /** ROI マネージャ（右パネル）の表示切替。 */
  toggleRoiManager(): void;
  /** LUT 選択ダイアログを開く（適用は選択時に対象タイルへ）。 */
  openLut(): void;
  /** コントラスト調整（W/L）ダイアログを開く（対象=選択→無ければ先頭タイル）。 */
  openWindowLevel(): void;
  /** レイアウト列数（0=自動）。行は自動。 */
  setLayoutCols(cols: number): void;
  /** Row×Col レイアウト指定（各 0=自動）。任意レイアウト用。 */
  setLayoutGrid(rows: number, cols: number): void;
  toggleRefLines(): void;
  /** 画像下のツールパネル（操作バー＋スライダー群）の表示切替。全タイル共通。 */
  toggleToolPanel(): void;
  /** 値スケールバー（W/L 窓のカラーバー）の表示切替。全タイル共通・保存される。 */
  toggleScaleBar(): void;
  /** 対象タイルの Sync を一括 ON/OFF。 */
  setSyncTargets(on: boolean): void;
  /** 未実装機能の「近日対応」通知（メニュー用プレースホルダ）。 */
  comingSoon(name: string): void;
  /** 対象シリーズを ImageJ の HyperStack として開く（ローカル ImageJ 起動）。 */
  bridgeImageJ(): void;
  /** 対象タイルのシリーズで 3D Viewer ウィンドウを開く。 */
  launchViewer3D(): void;
  /** 対象タイルのシリーズで MPR ウィンドウを開く。 */
  launchMpr(): void;
  /** 対象タイルのシリーズで Slicer ウィンドウを開く。 */
  launchSlicer(): void;
  launchVirtualEndo(): void;
  /** 対象タイルのシリーズで Curved MPR ウィンドウを開く。 */
  launchCurvedMpr(): void;
  /** プラグインから中心線を渡して Curved MPR 窓を開く（H73）。出所は呼び出し側（host）が渡す。 */
  openCurvedMpr(spec: PluginCurvedMprSpec, producer: { id: string; name: string; version: string }): Promise<PluginCurvedMprResult>;
  /** プラグインから視点・クリップ面を渡して 3D 窓を開く（出所は呼び出し側（host）が渡す）。 */
  openViewer3d(spec: PluginViewer3dSpec, producer: { id: string; name: string; version: string }): Promise<PluginViewer3dResult>;
  /** プラグインが計算した値を一時シリーズのタイルとして開く。出所は呼び出し側（host）が渡す。保管庫には保存されない。 */
  openTransientSeries(spec: PluginTransientSeriesSpec, producer: { id: string; name: string }): Promise<PluginTransientSeriesHandle>;
  /** 対象タイルのシリーズで Histogram 解析ダイアログを開く。 */
  openHistogram(): void;
  /** 対象タイルのシリーズで値の点検（Probe の点の時間曲線）ダイアログを開く。 */
  openValueInspector(): void;
  /** 対象タイルのシリーズでリサンプル・切り抜きダイアログを開く。 */
  openResample(): void;
  /** 開いている患者のタイルを候補に、つなぎ合わせダイアログを開く。 */
  openStitch(): void;
  /** 対象タイルの表示中スライス 1 枚でフーリエ解析（2D-DFT）ダイアログを開く。 */
  openFourier(): void;
  /** 対象タイル（PET のみ）で SUV 校正ダイアログを開く。 */
  openSuv(): void;
  /** 対象タイルのシリーズで Tag Viewer（DICOM 属性表示）を開く。 */
  openTagViewer(): void;
  /** 対象タイルのシリーズで Texture（Radiomics 可視化マップ）ダイアログを開く。 */
  openTexture(): void;
  openFilterImage(): void;
  /** 対象タイルに、LoG の派生シリーズを色分けで重ねるダイアログを開く。 */
  openFilterLayers(): void;
  /** GLAM 解析（ROI 全体の記述子）を別ウィンドウで開く。 */
  openGlamAnalysis(): void;
  /** Radiomics 特徴量（ROI 全体の特徴量表）を別ウィンドウで開く。 */
  openRoiFeatures(): void;
  /** 保存済みの SEG を選び、その ROI の最大断面のスライスへ移動するダイアログを開く。 */
  openMaxSection(): void;
  openIbsiCheck(): void;
  /** 対象タイルのスタディでレポート編集ダイアログを開く。 */
  openReport(): void;
  /** 対象タイルの表示中の画像を、レポートのキー画像へ登録／解除する（登録済みなら解除）。 */
  toggleKeyImage(): void;
  /** 対象タイルの表示中の画像を Secondary Capture として保存するダイアログを開く。 */
  saveScreenCapture(): void;
  /** 対象タイルの表示中の画像を PNG・JPEG・TIFF で書き出す窓を開く。 */
  exportImage(): void;
  exportMovie(): void;
  /** 画面の割り付けを紙の大きさに組んで印刷する（PDF に保存する）窓を開く。 */
  print(): void;
  /** 対象タイルのシリーズ内で次（1）・前（-1）のキー画像へ移す。 */
  goKeyImage(dir: 1 | -1): void;
  /** 対象タイルの画像をクリップボードへコピーする（ROI・文字の重ね描きは含まない）。 */
  copyImage(): void;
}

/** 2D Viewer 画面ツールバー。グループ分けしたアイコン行（対象=選択 or 全）。 */
export function Viewer2DToolbar({
  actions,
  layoutCols,
  refLines,
  activeTool,
  selectedCount,
  targetCount,
  targetLabel,
  customizeOpen,
  onCustomizeOpenChange,
  wl = { modality: undefined, windows: null },
}: {
  actions: ViewerActions;
  layoutCols: number;
  refLines: boolean;
  activeTool: string;
  selectedCount: number;
  targetCount: number;
  /** 全患者モードで複数の患者を表示中のとき、「対象」の表示を差し替える（誰に効くかを明示する）。 */
  targetLabel?: string;
  customizeOpen: boolean;
  onCustomizeOpenChange: (open: boolean) => void;
  /** W/L の一覧に使う、操作の対象のタイルの情報。 */
  wl?: WlContext;
}) {
  const { t } = useI18n();
  const presets = useWlPresets();
  const choices = wlChoices(presets, wl, actions, t);
  const prefs = useToolbarPrefs("viewer2d");
  const findingsUi = useFindingsUi();
  const showFindings = findingsUi.available && findingsUi.hasRuns;
  const toggled = (active: boolean): React.CSSProperties => ({ ...btn, ...(active ? on : null) });
  const toolButton = (id: string, testId: string, title: string) => (
    <button data-testid={testId} onClick={() => actions.setTool(id)} style={toggled(activeTool === id)} title={title}>
      <ToolIcon id={id} size={16} style={activeTool === id ? activeIcon : undefined} />
    </button>
  );
  const syncButton = (value: boolean) => (
    <button onClick={() => actions.setSyncTargets(value)} style={{ ...btn, display: "inline-flex", alignItems: "center", gap: 3 }} title={t(value ? "viewer2d.tb.syncOn" : "viewer2d.tb.syncOff")}>
      <ToolIcon file={UI_ICON_FILES.sync} size={14} />{value ? "ON" : "OFF"}
    </button>
  );
  const iconButton = (testId: string | undefined, onClick: () => void, title: string, file: string) => (
    <button data-testid={testId} onClick={onClick} style={btn} title={title}><ToolIcon file={file} size={16} /></button>
  );
  const item = (id: string, group: Group, label: string, node: React.ReactElement, extra: { fixed?: boolean; available?: boolean } = {}) => ({
    id, group, label, node, available: true, ...extra,
  });
  // 既定の並び。id は利用者の設定に保存されるので変えない。ここに足す項目は、メニューからも使えるようにする。
  const items = [
    item("layout", "layout", t("viewer2d.layout"), (
      <select value={layoutCols} onChange={(e) => actions.setLayoutCols(Number(e.target.value))} style={select} title={t("viewer2d.layout")}>
        <option value={0}>{t("viewer2d.layout.auto")}</option>
        {[1, 2, 3, 4].map((c) => (
          <option key={c} value={c}>{c} {t("viewer2d.layout.cols")}</option>
        ))}
      </select>
    )),
    item("syncOn", "sync", t("viewer2d.tb.syncOn"), syncButton(true)),
    item("syncOff", "sync", t("viewer2d.tb.syncOff"), syncButton(false)),
    item("refLines", "sync", t("viewer2d.refLines.label"), (
      <button onClick={actions.toggleRefLines} style={toggled(refLines)} title={t("viewer2d.refLines.toggle")}><ToolIcon file={UI_ICON_FILES.refLines} size={16} style={refLines ? activeIcon : undefined} /></button>
    )),
    item("crossPoint", "sync", t("viewer2d.crossPoint.tool"), (
      <button onClick={() => actions.setTool(TOOL_IDS.crossPoint)} style={toggled(activeTool === TOOL_IDS.crossPoint)} title={t("viewer2d.crossPoint.hint")} data-testid="tool-cross-point">✛</button>
    )),
    item("roiRange", "sync", t("viewer2d.roi.range"), (
      <button onClick={() => actions.setTool(TOOL_IDS.roiRange)} style={toggled(activeTool === TOOL_IDS.roiRange)} title={t("viewer2d.roi.range.hint")} data-testid="tool-roi-range">⬚</button>
    )),
    item("wl", "tools", t("viewer2d.tool.wl"), toolButton(TOOL_IDS.windowLevel, "toolbar-tool-wl", t("viewer.status.wl"))),
    item("pan", "tools", t("viewer2d.tool.pan"), toolButton(TOOL_IDS.pan, "toolbar-tool-pan", t("viewer.pan"))),
    item("zoom", "tools", t("viewer2d.tool.zoom"), toolButton(TOOL_IDS.zoom, "toolbar-tool-zoom", t("viewer.zoomIn"))),
    item("brushSize", "tools", t("viewer2d.tool.brushSize"), (
      <BrushSizeField bounds={actions.getBrushBounds} onChange={actions.setBrushSize} />
    ), { fixed: true, available: activeTool === TOOL_IDS.brush || activeTool === TOOL_IDS.eraser }),
    // W/L プリセット（対象タイル）
    item("wlPreset", "image", t("viewer2d.wl.preset"), (
      <select
        data-testid="toolbar-wl-preset"
        value=""
        onChange={(e) => {
          const v = e.target.value;
          if (v === "__default__") actions.resetWindow();
          else if (v === "__edit__") actions.editPresets();
          else choices.find((c) => c.id === v)?.run();
          e.target.value = "";
        }}
        style={select}
        title={t("viewer2d.wl.preset")}
      >
        <option value="">{t("viewer2d.wl.preset")}</option>
        <option value="__default__">{t("viewer2d.wl.default")}</option>
        {choices.map((c) => (
          <option key={c.id} value={c.id}>{c.label}</option>
        ))}
        <option value="__edit__">{t("viewer2d.wl.edit")}</option>
      </select>
    )),
    item("invert", "image", t("viewer.invert"), iconButton("toolbar-invert", actions.invert, t("viewer.invert"), UI_ICON_FILES.invert)),
    // LUT は適切なアイコンが無いためテキスト
    item("lut", "image", t("viewer.lut"), <button data-testid="toolbar-lut" onClick={actions.openLut} style={btn} title={t("viewer.lut")}>{t("viewer.lut")}</button>),
    item("rotate", "image", t("viewer.rotate"), iconButton("toolbar-rotate", actions.rotate90, t("viewer.rotate"), UI_ICON_FILES.rotate)),
    item("flipH", "image", t("viewer.flipH"), iconButton("toolbar-flip-h", actions.flipH, t("viewer.flipH"), UI_ICON_FILES.flipH)),
    item("flipV", "image", t("viewer.flipV"), iconButton("toolbar-flip-v", actions.flipV, t("viewer.flipV"), UI_ICON_FILES.flipV)),
    item("fit", "view", t("viewer.fit"), iconButton("toolbar-fit", actions.fit, t("viewer.fit"), UI_ICON_FILES.fit)),
    item("reset", "view", t("viewer.reset"), iconButton("toolbar-reset", actions.reset, t("viewer.reset"), UI_ICON_FILES.reset)),
    // Undo/Redo は適切なアイコンが無いためグリフ
    item("undo", "view", t("viewer.undo"), <button onClick={actions.undo} style={btn} title={t("viewer.undo")}>↶</button>),
    item("redo", "view", t("viewer.redo"), <button onClick={actions.redo} style={btn} title={t("viewer.redo")}>↷</button>),
  ];

  const shown = visibleEntries(items, prefs);
  const children: React.ReactElement[] = [];
  for (const group of GROUPS) {
    const inGroup = shown.filter((i) => i.group === group);
    if (inGroup.length === 0) continue;
    if (children.length > 0) children.push(<Sep key={`sep-${group}`} />);
    for (const i of inGroup) children.push(cloneElement(i.node, { key: i.id }));
  }

  return (
    <>
      <div
        data-testid="viewer2d-toolbar"
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onCustomizeOpenChange(true);
        }}
      >
        <OverflowRow style={bar} moreTestId="viewer2d-toolbar-more">
          {children}
          {showFindings && <FindingsButton key="findings" />}
          <span key="target" style={{ marginLeft: "auto", fontSize: 11, color: "#6b7785", whiteSpace: "nowrap", flexShrink: 0 }}>
            {selectedCount > 0
              ? t("viewer2d.tb.targetSelected", { n: selectedCount })
              : (targetLabel ?? t("viewer2d.tb.targetAll", { n: targetCount }))}
          </span>
        </OverflowRow>
      </div>
      {customizeOpen && (
        <ToolbarCustomizeDialog
          toolbar="viewer2d"
          items={items}
          groupLabels={Object.fromEntries(GROUPS.map((g) => [g, t(`toolbarCustom.group2d.${g}`)]))}
          onClose={() => onCustomizeOpenChange(false)}
        />
      )}
    </>
  );
}

const GROUPS = ["layout", "sync", "tools", "image", "view"] as const;
type Group = (typeof GROUPS)[number];

function Sep() {
  return <span data-sep="" style={{ width: 1, alignSelf: "stretch", background: "#dde4ea", margin: "0 3px" }} />;
}

const bar: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 4,
  flexWrap: "nowrap",
  overflowX: "auto",
  padding: "5px 8px",
  background: "#f2f5f8",
  borderBottom: "1px solid #e1e7ee",
};
const btn: React.CSSProperties = {
  flexShrink: 0,
  minWidth: 30,
  padding: "3px 8px",
  border: "1px solid #cdd5de",
  borderRadius: 6,
  background: "#fff",
  cursor: "pointer",
  fontSize: 13,
};
const on: React.CSSProperties = { background: "#0b5cad", border: "1px solid #0b5cad", color: "#fff" };
const select: React.CSSProperties = {
  flexShrink: 0,
  padding: "3px 6px",
  border: "1px solid #cdd5de",
  borderRadius: 6,
  background: "#fff",
  fontSize: 13,
};
