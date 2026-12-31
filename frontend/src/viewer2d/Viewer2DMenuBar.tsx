/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { toggleFindingsPanel, useFindingsUi } from "../aifinding/findingsUiStore";
import { removeSurfaceFromPlugin, showSurfaceValuesFromPlugin } from "../plugins/pluginSurfaceValuesApi";
import { showLinesFromPlugin } from "../plugins/pluginLinesApi";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../i18n/i18n";
import { type ViewerActions } from "./Viewer2DToolbar";
import { spansPatients } from "./tileScope";
import { wlChoices, type WlContext } from "./wlChoices";
import { useWlPresets } from "./wlPresetStore";
import { TOOL_IDS } from "../viewer/toolIds";
import { clearCrossPoint } from "../viewer/crossPoint";
import { changeRoiStatsDisplay, useRoiStatsDisplay } from "../viewer/roiStatsDisplay";
import { usePluginMenu, runPluginBackend } from "../plugins/pluginRegistry";
import { setPluginToolHostSeed } from "../plugins/pluginToolHost";
import { groupViewerPluginItems } from "../plugins/pluginMenuGroups";
import type { PluginHostSeed, PluginManifest, Viewer2DSurface } from "../plugins/pluginTypes";
import {
  getVesselModel,
  listVesselModels,
  putVesselAnalysis,
  registerPluginVesselModel,
} from "../plugins/pluginVesselApi";
import { openAfterAnalysisPut, openVesselModel3dFromPlugin } from "../viewer3d/openVesselModel3d";
import { openPluginWindow } from "../plugins/pluginWindowApi";
import { mountValueViewport, mountVolumeView } from "../plugins/pluginViewportApi";
import { measureMask, meshFromMask } from "../plugins/pluginMeshApi";
import { exportMeshStlFromPlugin } from "../plugins/pluginMeshExportApi";
import { measureLabels } from "../plugins/pluginLabelStatsApi";
import { extractCenterline, sampleCenterlineFrames } from "../plugins/pluginCenterlineApi";
import { measureMaskCrossSections, orientCenterlineGraph } from "../plugins/pluginVesselMeasureApi";
import { deletePluginStore, loadPluginStore, savePluginStore } from "../plugins/pluginStore";
import { openLogViewer } from "../system/LogViewer";
import { openMemoryMonitor } from "../system/memoryMonitor";
import { openUsersCommunity } from "../help/links";
import { openDeveloperContact } from "../help/DeveloperContact";
import { openUninstallGuide } from "../help/UninstallGuide";
import { openResearchUseTerms } from "../help/ResearchUseConsent";
import { runUpdateCheck } from "../help/UpdateNotice";
import { useUpdateState } from "../help/updateState";
import { updateMenuLabel } from "../help/updateLabel";
import { desktop, isDesktop } from "../desktopBridge";
import { useWindowMenu } from "../window/windowMenuItems";
import { httpGet } from "../http";
import { openThreshold } from "../viewer/thresholdTool";

interface MenuItem {
  label: string;
  /** サブメニューを持つ場合や区切り線では onClick 不要。 */
  onClick?: () => void;
  checked?: boolean;
  /** ▸ で展開する子項目（例: W/L プリセット）。 */
  submenu?: MenuItem[];
  /** この項目の直前に区切り線を挿入。 */
  separatorBefore?: boolean;
  /** ボタンではなく任意の UI を描画する（例: レイアウトの行×列入力）。close で親メニューを閉じる。 */
  render?: (close: () => void) => React.ReactNode;
  /** E2E検証(automator)用の安定セレクタ。翻訳テキストに依存させたくない項目にのみ付与する。 */
  testId?: string;
  disabled?: boolean;
  /** 押せない理由などの補足（ツールチップ）。 */
  title?: string;
}

/** レイアウトのプリセット（行 × 列）。 */
const LAYOUT_PRESETS: [number, number][] = [
  [1, 1],
  [1, 2],
  [2, 1],
  [2, 2],
  [1, 3],
  [3, 1],
  [2, 3],
  [3, 3],
];

/** 2D Viewer 画面メニューバー。MainScreen の MenuBar と同じドロップダウン流儀。 */
/**
 * H8 の既定の患者キー。**対象タイル**（選択→無ければ先頭）から引く。
 * プラグインに患者を名乗らせると、取り違えたときに別患者の記録へ書き込む事故になる。
 */
function currentPatientKey(actions: ViewerActions): string {
  const keys = actions.getTargets().map((tg) => tg.patientKey);
  // 全患者モードでは対象が複数の患者にまたがりうる。先頭の患者に黙って書くと別患者の記録を壊すので断る。
  if (spansPatients(keys)) {
    throw new Error("対象のタイルが複数の患者にまたがっているため、患者単位の保存領域は使えません（1 人の患者のタイルだけを選んでください）");
  }
  return keys[0] ?? "";
}

export function Viewer2DMenuBar({
  actions,
  onCustomizeToolbar,
  refLines,
  panelVisible,
  scaleBarOn,
  activeTool,
  gridRows,
  gridCols,
  isDemo,
  hanging,
  wl = { modality: undefined, windows: null },
  onClose,
  onOpenAiSeg,
}: {
  /** W/L の一覧に使う、操作の対象のタイルの情報。 */
  wl?: WlContext;
  actions: ViewerActions;
  onCustomizeToolbar: () => void;
  refLines: boolean;
  /** 画像下ツールパネルの表示状態（View メニューのチェック表示用）。 */
  panelVisible: boolean;
  /** 値スケールバーの表示状態（全タイル共通。View メニューのチェック表示用）。 */
  scaleBarOn: boolean;
  activeTool: string;
  gridRows: number;
  gridCols: number;
  /** 公開デモ（backendが該当APIを403にする）。ImageJ/プラグイン実行/システムログ・メモリモニタを隠す。 */
  isDemo: boolean;
  /** ハンギングプロトコル。タイルを置き換える操作なので、プラグインへ渡る {@link ViewerActions} には載せない。 */
  hanging: { open: () => void; undo: () => void; canUndo: boolean; manage: () => void; saveCurrent: () => void };
  onClose: () => void;
  /** 「AI 分割」を開く。画像を送るのでプラグインへ渡る {@link ViewerActions} には載せない。無ければ項目を出さない。 */
  onOpenAiSeg?: () => void;
}) {
  const { t, locale } = useI18n();
  const updateState = useUpdateState();
  const presets = useWlPresets();
  const statsDisplay = useRoiStatsDisplay();
  // host の中身はサーフェスに依らず同一。違うのは「どのメニューに出るか」だけなので、
  // 組み立てを 1 本にして surface だけ差し替える（2 本に分けると片方だけ H## を足す事故になる）。
  // `ai` / `file` はここでは作らない。マニフェストと結び付けて launchPlugin が注入する
  // （PluginHostSeed の注記を参照）。
  // プラグインへ渡す host は窓を開いた時に 1 回作られ、開いている間ずっと使われる。`actions` は描画のたびに作り直される
  // （タイルの増減を反映する）ので、そのまま閉じ込めると、窓を開いたあとに開いたタイルを getTargets などが見失う。
  // 呼ぶたびに最新の actions を引く。
  const actionsRef = useRef(actions);
  actionsRef.current = actions;
  const liveActions = useMemo(
    () => new Proxy({} as ViewerActions, { get: (_t, k) => (actionsRef.current as unknown as Record<string | symbol, unknown>)[k] }),
    [],
  );
  const makeViewerHost = (surface: Viewer2DSurface) => (m: PluginManifest): PluginHostSeed => ({
    surface,
    pluginId: m.id,
    t,
    // プラグインが自前の文言を持つ場合の言語判定に使う（`t()` は本体のキーしか引けない）。
    locale,
    notify: (msg) => window.alert(msg),
    runBackend: (payload) => runPluginBackend(m.id, payload),
    actions: liveActions,
    // 問い合わせ系は liveActions の実装へ委譲（対象の定義＝選択→無ければ全、を命令系と共有するため）。
    getTargets: () => liveActions.getTargets(),
    getViewState: (tileId) => liveActions.getViewState(tileId),
    getPixelData: (tileId, opts) => liveActions.getPixelData(tileId, opts),
    // H35 / H36: 校正の出自と XA の表示状態。**画素だけ渡して意味を渡さない**のを避ける
    // （数値は取れるのに「近似か実測か」「差分中か」が分からない状態を作らない）。
    getSpatialCalibration: (tileId) => liveActions.getSpatialCalibration(tileId),
    getXaState: (tileId) => liveActions.getXaState(tileId),
    getXaCine: (tileId) => liveActions.getXaCine(tileId),
    getAngioReportFeatures: () => liveActions.getAngioReportFeatures(),
    getXaGeometry: (tileId) => liveActions.getXaGeometry(tileId),
    // H11 / H12: 3D 血管モデルの受け渡しと、解析値の書き戻し（A7）。
    // タイルに紐付かない（再構成はセッション単位の登録簿）ので liveActions を経由しない。
    // 🔴 出自は host が入れる。**本体は FFR を計算しない**（fw/angio-design.md §11.1）。
    listVesselModels: () => listVesselModels(),
    getVesselModel: (runId) => getVesselModel(runId),
    // 送信が成功したら 3D 画面（色と凡例）を開く。旧 3D QCA ダイアログの「3D で開く」に代わる入口。
    putVesselAnalysis: (runId, result) =>
      openAfterAnalysisPut(putVesselAnalysis(runId, result, { id: m.id, name: m.name, version: m.version }), runId),
    // H73: プラグインが作った 3D 血管モデルを登録簿へ入れる（本体の 3D 表示・QFR の色マップが読む）。
    registerVesselModel: (model) =>
      registerPluginVesselModel(model, { id: m.id, name: m.name, version: m.version }),
    // H74: 登録したモデルの 3D 画面を開く（色は乗せない）。
    openVesselModel3d: (runId) => openVesselModel3dFromPlugin(runId),
    // 出所ラベルはプラグイン任せにしない: host が必ずマニフェストの表示名を入れる。
    showOverlay: (tileId, overlay) => liveActions.showOverlay(tileId, { ...overlay, label: m.name }),
    showLabelVolume: (tileId, req) => liveActions.showLabelVolume(tileId, req, { id: m.id, name: m.name }),
    clearOverlay: (tileId) => liveActions.clearOverlay(tileId),
    // 出所（id/name/version）は host がマニフェストから入れる。プラグインに名乗らせない。
    saveDerivedSeries: (tileId, req) =>
      liveActions.saveDerivedSeries(tileId, req, { id: m.id, name: m.name, version: m.version }),
    // H9: 出所（id/name/version）は host がマニフェストから入れる。プラグインに名乗らせない。
    saveStructuredReport: (tileId, req) =>
      liveActions.saveStructuredReport(tileId, req, { id: m.id, name: m.name, version: m.version }),
    // PDF の文書（Encapsulated PDF）。出所は host がマニフェストから入れる。
    saveEncapsulatedPdf: (tileId, req) =>
      liveActions.saveEncapsulatedPdf(tileId, req, { id: m.id, name: m.name, version: m.version }),
    // H37: アンギオ解析 SR。出所（id/name/version）は host がマニフェストから入れる。
    saveAngioReport: (tileId, req) =>
      liveActions.saveAngioReport(tileId, req, { id: m.id, name: m.name, version: m.version }),
    // H38: 表示状態（GSPS）。出所は host が入れる。
    savePresentationState: (tileId, req) =>
      liveActions.savePresentationState(tileId, req, { id: m.id, name: m.name, version: m.version }),
    // H39: レポートへの差し込み候補。出所は host が入れる。
    publishAnalysisResult: (tileId, input) =>
      liveActions.publishAnalysisResult(tileId, input, { id: m.id, name: m.name, version: m.version }),
    // H22 / H23: 出所（プラグイン id・名前・版）は**本体が付ける**。
    // プラグイン側から渡させると、出力の由来を書き換えられる。
    // （レポートへの差し込みは H39 が上で受けている。H25 は同じ機能の重複だったので採らない。）
    saveSegmentation: (req) =>
      liveActions.saveSegmentation(req, { id: m.id, name: m.name, version: m.version }),
    saveRtDose: (req) => liveActions.saveRtDose(req, { id: m.id, name: m.name, version: m.version }),
    // H5: ROI の読み出しと、ROI に紐付くプラグイン属性。**pluginId は host が入れる**ので、
    // プラグインは他プラグイン（や本体）の属性名前空間に触れない。
    getRois: (tileId) => liveActions.getRois(tileId),
    // H80 / H81: ラベルマップのセグメント（読み出しのみ）。
    listSegments: (tileId) => liveActions.listSegments(tileId),
    loadSegmentMask: (tileId, segmentationId, segmentIndex) => liveActions.loadSegmentMask(tileId, segmentationId, segmentIndex),
    subscribeSegments: (listener) => liveActions.subscribeSegments(listener),
    getRois3d: () => liveActions.getRois3d(),
    subscribeRois3d: (listener) => liveActions.subscribeRois3d(listener),
    // H10 / H21: ボリュームの読み出しと位置合わせ。**プラグインに計算を持たせない**
    // （位置合わせの答えが 2 つになるのを避ける。fw/registration-design.md）。
    loadVolume: (ref, onProgress) => liveActions.loadVolume(ref, onProgress),
    estimateVolume: (ref) => liveActions.estimateVolume(ref),
    readXaSeries: (ref) => liveActions.readXaSeries(ref),
    readXaSeriesFrame: (ref, frameIndex) => liveActions.readXaSeriesFrame(ref, frameIndex),
    registerVolumes: (req, onProgress) => liveActions.registerVolumes(req, onProgress),
    resampleVolume: (source, transform, target) => liveActions.resampleVolume(source, transform, target),
    projectPoints: (transform, points, target) => liveActions.projectPoints(transform, points, target),
    goTo: (tileId, dims) => liveActions.goTo(tileId, dims),
    selectRoi: (tileId, roiUid, exclusive) => liveActions.selectRoi(tileId, roiUid, exclusive),
    getRoiMeta: (roiUid) => liveActions.getRoiMeta(roiUid, m.id),
    setRoiMeta: (roiUid, patch) => liveActions.setRoiMeta(roiUid, m.id, patch),
    // 作る ROI には「どのプラグインが作ったか」の印を**本体が**付ける（pluginId はここで入れる。名乗らせない）。
    createRoi: (tileId, req) => liveActions.createRoi(tileId, { pluginId: m.id, pluginName: m.name }, req),
    removeCreatedRoi: (roiUid) => liveActions.removeCreatedRoi(roiUid, m.id),
    proposeRois: (tileId, rois) => liveActions.proposeRois(tileId, { pluginId: m.id, pluginName: m.name, version: m.version }, rois),
    withdrawRoiProposals: (roiUids) => liveActions.withdrawRoiProposals(roiUids, m.id),
    removeLabelVolume: (segmentationId) => liveActions.removeLabelVolume(segmentationId, m.id),
    subscribeRois: (listener) => liveActions.subscribeRois(listener),
    // H8: プラグイン専用の保存領域（患者単位・backend 保管）。**pluginId と patientKey は
    // host が入れる**。患者は対象タイルから引くので、プラグインが別患者の領域を勝手に
    // 触ることはない（明示指定した場合を除く）。
    loadStore: (patientKey) => loadPluginStore(m.id, patientKey ?? currentPatientKey(liveActions)),
    saveStore: (json, opts) =>
      savePluginStore(
        m.id,
        opts?.patientKey ?? currentPatientKey(liveActions),
        json,
        opts?.version ?? null,
      ),
    deleteStore: (patientKey) => deletePluginStore(m.id, patientKey ?? currentPatientKey(liveActions)),
    // ── H30〜H33: 「見せる」側の貸し出し（fw/subtraction-design.md §15.4） ──
    // どれも**サブトラクションを知らない汎用の能力**である。本体側に機能固有の語を持ち込まない。
    openWindow: (opts) =>
      openPluginWindow(
        { id: m.id, name: m.name },
        // 出所の表示は本体が入れる。プラグインからは消せない（§15.8）。
        {
          ...opts,
          originLabel: t("viewer2d.plugin.overlayLabel", { name: m.name }),
          closeLabel: t("common.close"),
          keepOpenLabel: t("pluginWindow.keepOpen"), minimizeLabel: t("pluginWindow.minimize"), maximizeLabel: t("pluginWindow.maximize"), restoreLabel: t("pluginWindow.restore"),
        },
      ),
    mountViewport: (el, volume, referenceTileId, opts) => {
      // 幾何の委譲先は「そのタイルが表示しているシリーズのスタック」。
      // ここが取れなければ**表示しない**（幾何を作り直して辻褄を合わせない）。
      //
      // 🔴 ただし **null を返して終わらない**。返すとプラグイン側では「黒い面」としか
      // 見えず、原因を追う手がかりが 1 つも残らない。実際、開発中に HMR でコマンド登録が
      // 古いまま残り（登録の useEffect は [commandKey] 依存なので再実行されない）、
      // `getStackImageIds` を持たないオブジェクトが registry に残って**静かに 3 面とも
      // 出ない**という形で踏んだ。理由を持った例外にして、呼び出し側に見せる。
      const ids = liveActions.getStackImageIds?.(referenceTileId);
      if (!ids || ids.length === 0) {
        throw new Error(
          `mountViewport: could not resolve the reference stack for tile ` +
            `${referenceTileId ?? "(target)"}. ` +
            (typeof liveActions.getStackImageIds !== "function"
              ? "getStackImageIds is missing on ViewerActions — reload the app (a stale HMR registration does this)."
              : "The tile has no image stack."),
        );
      }
      return mountValueViewport(el, m.id, volume, ids, opts);
    },
    mountVolumeView: (el, volume, opts) => mountVolumeView(el, m.id, volume, opts),
    measureMask: (mask, opts) => measureMask(mask, opts),
    meshFromMask: (mask, opts) => meshFromMask(mask, opts),
    exportMeshStl: (spec) => exportMeshStlFromPlugin(spec),
    measureLabels: (labels, values, opts) => measureLabels(labels, values, opts),
    extractCenterline: (mask, opts) => extractCenterline(mask, opts),
    sampleCenterlineFrames: (polyline, opts) => sampleCenterlineFrames(polyline, opts),
    measureMaskCrossSections: (mask, polyline, opts) => measureMaskCrossSections(mask, polyline, opts),
    orientCenterlineGraph: (graph, rootNodeId) => orientCenterlineGraph(graph, rootNodeId),
    // H73: 出所（id/name/version）は host がマニフェストから入れる。
    openCurvedMpr: (spec) => liveActions.openCurvedMpr(spec, { id: m.id, name: m.name, version: m.version }),
    openViewer3d: (spec) => liveActions.openViewer3d(spec, { id: m.id, name: m.name, version: m.version }),
    // 出自は host が入れる。3D 窓を開く（シリーズの解決・一時／連結の拒否）は openViewer3d と同じ経路。
    showSurfaceValues: (spec) => {
      const producer = { id: m.id, name: m.name, version: m.version };
      return showSurfaceValuesFromPlugin(spec, producer, (s) => liveActions.openViewer3d(s, producer));
    },
    removeSurface: (key) => removeSurfaceFromPlugin(key, m.id),
    showLines: (spec) => {
      const producer = { id: m.id, name: m.name, version: m.version };
      return showLinesFromPlugin(spec, producer, (s) => liveActions.openViewer3d(s, producer));
    },
    // 出所（id/name）は host が入れる。一時タイルの見出しにプラグイン名が必ず出る。
    openTransientSeries: (spec) => liveActions.openTransientSeries(spec, { id: m.id, name: m.name }),
    mountSeriesPanel: (el, series, opts) => liveActions.mountSeriesPanel(el, series, opts),
  });
  /** 「プラグイン」メニューに出るもの。 */
  // アシスタントからのプラグインツール呼び出しに使うホストの素（メニューのクリックと同じ組み立てを共有する）
  useEffect(() => {
    setPluginToolHostSeed(makeViewerHost("viewer2d.menu"));
  });
  useEffect(() => () => setPluginToolHostSeed(null), []);
  const pluginItems = usePluginMenu("viewer2d.menu", makeViewerHost("viewer2d.menu"));
  /** 「解析」メニューに出るもの（`fw/subtraction-design.md` §15.8）。 */
  const analysisPluginItems = usePluginMenu(
    "viewer2d.menu.analysis",
    makeViewerHost("viewer2d.menu.analysis"),
  );
  /** `category: "ai"` は「解析 ＞ AI ▸」にまとめる（どちらのサーフェスに宣言しても）。 */
  const pluginGroups = groupViewerPluginItems(pluginItems, analysisPluginItems);
  const windowItems = useWindowMenu(t);
  const findingsUi = useFindingsUi();
  const [open, setOpen] = useState<string | null>(null);
  // AI 分割に使える推論サーバーがあるか。登録は後から変わるので、メニューを開くたびに確かめる（null は未確認）
  const [hasInteractiveServer, setHasInteractiveServer] = useState<boolean | null>(null);
  const aiSegAvailable = !!onOpenAiSeg;
  useEffect(() => {
    if (open !== "roiTools" || !aiSegAvailable) return;
    let live = true;
    httpGet<Array<{ kind: string }>>("/api/inference/servers")
      .then((l) => live && setHasInteractiveServer(l.some((s) => s.kind === "nninteractive")))
      .catch(() => live && setHasInteractiveServer(null));
    return () => {
      live = false;
    };
  }, [open, aiSegAvailable]);
  /** 開いているメニューの左下（画面座標）。ドロップダウンは body へ出す（下記）。 */
  const [anchor, setAnchor] = useState<{ left: number; top: number }>({ left: 0, top: 0 });
  useEffect(() => {
    const close = () => setOpen(null);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, []);

  const menus: { id: string; label: string; items: MenuItem[] }[] = [
    {
      id: "file",
      label: t("main.menu.file"),
      items: [
        { label: t("viewer2d.copyImageMenu"), onClick: () => actions.copyImage() },
        { label: `${t("imgExport.menu")}…`, onClick: () => actions.exportImage(), testId: "viewer2d-file-export-image" },
        { label: `${t("movieExport.menu")}…`, onClick: () => actions.exportMovie(), testId: "viewer2d-file-export-movie" },
        { label: `${t("print.menu")}…`, onClick: () => actions.print(), testId: "viewer2d-file-print" },
        { label: t("common.close"), onClick: onClose },
        ...(isDesktop() ? [{ label: t("main.menu.exit"), onClick: () => void desktop()?.requestQuit?.(), testId: "menu-item-exit", separatorBefore: true }] : []),
      ],
    },
    {
      id: "view",
      label: t("viewer2d.menu.view"),
      items: [
        { label: t("viewer2d.refLines.label"), onClick: actions.toggleRefLines, checked: refLines },
        { label: t("viewer2d.crossPoint.tool"), onClick: () => actions.setTool(TOOL_IDS.crossPoint), checked: activeTool === TOOL_IDS.crossPoint },
        { label: t("viewer2d.crossPoint.clear"), onClick: () => clearCrossPoint() },
        { label: t("viewer2d.toolPanel.label"), onClick: actions.toggleToolPanel, checked: panelVisible },
        { label: t("viewer2d.scaleBar.label"), onClick: actions.toggleScaleBar, checked: scaleBarOn, testId: "menu-scalebar" },
        {
          label: t("viewer2d.layout"),
          testId: "viewer2d-menu-layout",
          submenu: [
            {
              label: t("viewer2d.layout.auto"),
              checked: gridRows === 0 && gridCols === 0,
              onClick: () => actions.setLayoutGrid(0, 0),
              testId: "layout-preset-auto",
            },
            ...[1, 2, 3, 4].map((c, i) => ({
              label: t("viewer2d.layout.colsAuto", { n: c }),
              checked: gridRows === 0 && gridCols === c,
              onClick: () => actions.setLayoutCols(c),
              separatorBefore: i === 0,
              testId: `layout-cols-${c}`,
            })),
            ...LAYOUT_PRESETS.map(([r, c], i) => ({
              label: `${r} × ${c}`,
              checked: gridRows === r && gridCols === c,
              onClick: () => actions.setLayoutGrid(r, c),
              separatorBefore: i === 0,
              testId: `layout-preset-${r}x${c}`,
            })),
            {
              label: t("viewer2d.layout.custom"),
              separatorBefore: true,
              render: (close: () => void) => (
                <LayoutCustomForm actions={actions} rows={gridRows} cols={gridCols} close={close} />
              ),
            },
            { label: t("viewer2d.hanging.menu.apply"), onClick: hanging.open, separatorBefore: true, testId: "layout-hanging-apply" },
            { label: t("viewer2d.hanging.menu.undo"), onClick: hanging.undo, disabled: !hanging.canUndo, testId: "layout-hanging-undo" },
            { label: t("viewer2d.hanging.menu.save"), onClick: hanging.saveCurrent, testId: "layout-hanging-save" },
            { label: t("viewer2d.hanging.menu.manage"), onClick: hanging.manage, testId: "layout-hanging-manage" },
          ],
        },
        {
          label: t("viewer2d.menu.slabMip"),
          testId: "menu-slab-mip",
          submenu: [
            { label: t("viewer2d.menu.slabMip.off"), onClick: () => actions.setSlab(null), testId: "menu-slab-off" },
            ...(["MIP", "MINIP", "AVG"] as const).map((p, i) => ({
              label: t(`viewer2d.menu.slabMip.${p.toLowerCase()}`),
              onClick: () => actions.setSlab(p),
              separatorBefore: i === 0,
              testId: `menu-slab-${p.toLowerCase()}`,
            })),
          ],
        },
        { label: t("toolbarCustom.menu"), onClick: onCustomizeToolbar, testId: "menu-item-toolbar-custom" },
        { label: t("viewer2d.tb.syncOn"), onClick: () => actions.setSyncTargets(true) },
        { label: t("viewer2d.tb.syncOff"), onClick: () => actions.setSyncTargets(false) },
        { label: `${t("main.toolbar.viewer3d")}…`, onClick: () => actions.launchViewer3D(), testId: "menu-viewer3d" },
        { label: `${t("main.toolbar.mpr")}…`, onClick: () => actions.launchMpr() },
        { label: `${t("main.toolbar.slicer")}…`, onClick: () => actions.launchSlicer() },
        { label: `${t("curvedMpr.title")}…`, onClick: () => actions.launchCurvedMpr() },
        { label: `${t("virtualEndo.title")}…`, onClick: () => actions.launchVirtualEndo(), testId: "menu-virtualendo" },
      ],
    },
    {
      id: "image",
      label: t("main.menu.image"),
      items: [
        { label: `${t("keyImage.toggle")}`, onClick: () => actions.toggleKeyImage(), testId: "viewer2d-image-keyimage-toggle" },
        { label: `${t("keyImage.next")}`, onClick: () => actions.goKeyImage(1), testId: "viewer2d-image-keyimage-next" },
        { label: `${t("keyImage.prev")}`, onClick: () => actions.goKeyImage(-1), testId: "viewer2d-image-keyimage-prev" },
        { label: `${t("saveSc.menu")}…`, separatorBefore: true, onClick: () => actions.saveScreenCapture(), testId: "viewer2d-image-save-sc" },
        {
          label: t("viewer2d.wl.preset"),
          separatorBefore: true,
          testId: "viewer2d-menu-wl-preset",
          submenu: [
            { label: t("viewer2d.wl.default"), onClick: actions.resetWindow, testId: "wl-preset-default" },
            ...wlChoices(presets, wl, actions, t).map((c) => ({ label: c.label, onClick: c.run, testId: c.testId })),
            { label: t("viewer2d.wl.edit"), onClick: actions.editPresets, separatorBefore: true, testId: "menu-wl-preset-edit" },
          ],
        },
        { label: `${t("viewer2d.wl.adjust.title")}…`, onClick: () => actions.openWindowLevel(), testId: "menu-wl-adjust" },
        { label: `${t("suv.menu")}…`, onClick: () => actions.openSuv(), testId: "menu-suv" },
        { label: t("viewer.invert"), onClick: actions.invert },
        { label: `${t("viewer.lut")}…`, onClick: actions.openLut, testId: "menu-lut" },
        { label: t("viewer.rotate"), onClick: actions.rotate90 },
        { label: t("viewer.flipH"), onClick: actions.flipH },
        { label: t("viewer.flipV"), onClick: actions.flipV },
        // 道具の選択。ツールバーで隠しても使えるように、メニューにも置く
        ...([["wl", TOOL_IDS.windowLevel], ["pan", TOOL_IDS.pan], ["zoom", TOOL_IDS.zoom]] as const).map(([name, id]) => ({
          label: t(`viewer2d.tool.${name}`),
          onClick: () => actions.setTool(id),
          checked: activeTool === id,
          testId: `menu-tool-${name}`,
        })),
        { label: t("viewer2d.tool.magnify"), onClick: () => actions.setTool(TOOL_IDS.magnify), checked: activeTool === TOOL_IDS.magnify },
        { label: t("viewer.fit"), onClick: actions.fit },
        { label: t("viewer.reset"), onClick: actions.reset },
        { label: t("viewer.undo"), onClick: actions.undo },
        { label: t("viewer.redo"), onClick: actions.redo },
        { label: t("viewer2d.menu.resample"), onClick: () => actions.openResample(), testId: "menu-resample", separatorBefore: true },
        { label: t("viewer2d.menu.stitch"), onClick: () => actions.openStitch(), testId: "menu-stitch" },
        {
          label: t("viewer2d.menu.sort"),
          submenu: [
            { label: t("viewer2d.sort.instanceAsc"), onClick: () => actions.sort("instanceAsc") },
            { label: t("viewer2d.sort.instanceDesc"), onClick: () => actions.sort("instanceDesc") },
            { label: t("viewer2d.sort.ippAsc"), onClick: () => actions.sort("ippAsc"), separatorBefore: true },
            { label: t("viewer2d.sort.ippDesc"), onClick: () => actions.sort("ippDesc") },
          ],
        },
      ],
    },
    {
      id: "roi",
      label: t("viewer2d.menu.roi"),
      items: [
        // ROI は面（楕円・円・矩形・ポリゴン・フリーハンド）・線（ポリゴンライン・フリーライン）・点。
        // 計測（長さ・角度など）は「計測」メニュー。計測はマスクにも RTSTRUCT にもならない。
        { label: t("viewer2d.roi.range"), onClick: () => actions.setTool(TOOL_IDS.roiRange), checked: activeTool === TOOL_IDS.roiRange },
        { label: t("viewer2d.roi.ellipse"), onClick: () => actions.setTool(TOOL_IDS.ellipse), checked: activeTool === TOOL_IDS.ellipse },
        { label: t("viewer2d.roi.circle"), onClick: () => actions.setTool(TOOL_IDS.circle), checked: activeTool === TOOL_IDS.circle },
        { label: t("viewer2d.roi.rect"), onClick: () => actions.setTool(TOOL_IDS.rect), checked: activeTool === TOOL_IDS.rect },
        // 輪郭系（Swing 版の POLYGON / FREEHAND / POLYLINE / FREELINE 相当）。
        // **閉じる（面）と閉じない（線）を別項目にする**（後から閉じ忘れに気付けないため）。
        { label: t("viewer2d.roi.polygon"), onClick: () => actions.setTool(TOOL_IDS.polygon), checked: activeTool === TOOL_IDS.polygon },
        { label: t("viewer2d.roi.freehand"), onClick: () => actions.setTool(TOOL_IDS.freehand), checked: activeTool === TOOL_IDS.freehand },
        { label: t("viewer2d.roi.polyline"), onClick: () => actions.setTool(TOOL_IDS.polyline), checked: activeTool === TOOL_IDS.polyline },
        { label: t("viewer2d.roi.freeLine"), onClick: () => actions.setTool(TOOL_IDS.freeLine), checked: activeTool === TOOL_IDS.freeLine },
        { label: t("viewer2d.roi.sculptor"), onClick: () => actions.setTool(TOOL_IDS.sculptor), checked: activeTool === TOOL_IDS.sculptor, separatorBefore: true },
        { label: t("viewer2d.roi.point"), onClick: () => actions.setTool(TOOL_IDS.point), checked: activeTool === TOOL_IDS.point },
        // テキスト注釈（所見名などの文字）。ROI ではないので統計・マスクの対象にならない。
        { label: t("viewer2d.roi.label"), onClick: () => actions.setTool(TOOL_IDS.label), checked: activeTool === TOOL_IDS.label, separatorBefore: true },
        { label: t("viewer2d.roi.arrowAnnotate"), onClick: () => actions.setTool(TOOL_IDS.arrowAnnotate), checked: activeTool === TOOL_IDS.arrowAnnotate },
        { label: t("viewer2d.roi.clear"), onClick: actions.clearRois, separatorBefore: true },
      ],
    },
    {
      id: "measure",
      label: t("viewer2d.menu.measure"),
      items: [
        { label: t("viewer2d.roi.length"), onClick: () => actions.setTool(TOOL_IDS.length), checked: activeTool === TOOL_IDS.length },
        { label: t("viewer2d.roi.bidirectional"), onClick: () => actions.setTool(TOOL_IDS.bidirectional), checked: activeTool === TOOL_IDS.bidirectional },
        { label: t("viewer2d.roi.angle"), onClick: () => actions.setTool(TOOL_IDS.angle), checked: activeTool === TOOL_IDS.angle },
        { label: t("viewer2d.roi.cobb"), onClick: () => actions.setTool(TOOL_IDS.cobbAngle), checked: activeTool === TOOL_IDS.cobbAngle },
        { label: t("viewer2d.roi.probe"), onClick: () => actions.setTool(TOOL_IDS.probe), checked: activeTool === TOOL_IDS.probe },
        { label: t("viewer2d.measure.clear"), onClick: actions.clearMeasurements, separatorBefore: true },
      ],
    },
    {
      id: "roiTools",
      label: t("viewer2d.menu.roiTools"),
      items: [
        { label: t("roiMgr.title"), onClick: actions.toggleRoiManager },
        // スプライン Fit は**描画モードではなく選択中 ROI への操作**なので ROI Tools 側に置く。
        { label: t("viewer2d.roi.splineFit"), onClick: actions.splineFitSelection },
        // 選択した ROI（2 つ以上・別のスライス）の間のスライスへ、形状補間で ROI を作る。
        { label: t("viewer2d.roi.interpolate"), onClick: actions.interpolateRois },
        { label: t("viewer2d.roi.join"), onClick: actions.joinPolylines },
        // 複製（同じ形の ROI をもう 1 つ）。貼り付け先は**現在表示中のスライス**。
        // 対象が無いときは実行側が理由をトーストで出す（項目を隠して迷わせない）。
        { label: t("viewer2d.roi.copy"), onClick: () => actions.copyRoi() },
        { label: t("viewer2d.roi.paste"), onClick: actions.pasteRoi },
        // 統計の表示モード。設定画面にも同じ 3 項目があり、ここから変えると設定へ書き戻る。
        {
          label: t("viewer2d.roi.stats"),
          submenu: [
            {
              label: t("viewer2d.roi.stats.beside"),
              onClick: () => changeRoiStatsDisplay({ placement: "beside" }),
              checked: statsDisplay.placement === "beside",
            },
            {
              label: t("viewer2d.roi.stats.corner"),
              onClick: () => changeRoiStatsDisplay({ placement: "corner" }),
              checked: statsDisplay.placement === "corner",
            },
            {
              label: t("viewer2d.roi.stats.off"),
              onClick: () => changeRoiStatsDisplay({ placement: "off" }),
              checked: statsDisplay.placement === "off",
            },
            {
              label: t("viewer2d.roi.stats.compact"),
              onClick: () => changeRoiStatsDisplay({ detail: "compact" }),
              checked: statsDisplay.detail === "compact",
              separatorBefore: true,
            },
            {
              label: t("viewer2d.roi.stats.full"),
              onClick: () => changeRoiStatsDisplay({ detail: "full" }),
              checked: statsDisplay.detail === "full",
            },
            {
              label: t("viewer2d.roi.stats.nameOnly"),
              onClick: () => changeRoiStatsDisplay({ detail: "nameOnly" }),
              checked: statsDisplay.detail === "nameOnly",
            },
            {
              label: t("viewer2d.roi.stats.showName"),
              onClick: () => changeRoiStatsDisplay({ showName: !statsDisplay.showName }),
              checked: statsDisplay.showName,
              separatorBefore: true,
            },
            {
              label: t("viewer2d.roi.stats.selectedOnly"),
              onClick: () => changeRoiStatsDisplay({ selectedOnly: !statsDisplay.selectedOnly }),
              checked: statsDisplay.selectedOnly,
              separatorBefore: true,
            },
          ],
        },
        { label: t("viewer2d.tool.brush"), onClick: () => actions.setTool(TOOL_IDS.brush), checked: activeTool === TOOL_IDS.brush },
        { label: t("viewer2d.tool.eraser"), onClick: () => actions.setTool(TOOL_IDS.eraser), checked: activeTool === TOOL_IDS.eraser },
        { label: t("viewer2d.tool.wand2d"), onClick: () => actions.setTool(TOOL_IDS.wand2d), checked: activeTool === TOOL_IDS.wand2d },
        { label: t("viewer2d.tool.region3d"), onClick: () => actions.setTool(TOOL_IDS.region3d), checked: activeTool === TOOL_IDS.region3d },
        { label: t("viewer2d.tool.levelset2d"), onClick: () => actions.setTool(TOOL_IDS.levelset2d), checked: activeTool === TOOL_IDS.levelset2d },
        { label: t("viewer2d.tool.threshold"), onClick: () => void openThreshold() },
        { label: t("viewer2d.tool.scissors"), onClick: () => actions.setTool(TOOL_IDS.scissors), checked: activeTool === TOOL_IDS.scissors },
        ...(onOpenAiSeg
          ? [{
              label: t("inference.seg.menu"), onClick: onOpenAiSeg, separatorBefore: true, testId: "menu-ai-seg",
              disabled: hasInteractiveServer === false,
              title: hasInteractiveServer === false ? t("inference.seg.menu.none") : undefined,
            }]
          : []),
      ],
    },
    {
      id: "tools",
      label: t("main.menu.tools"),
      items: [
        { label: t("main.toolbar.tagViewer"), onClick: () => actions.openTagViewer() },
        { label: t("main.toolbar.report"), onClick: () => actions.openReport() },
      ],
    },
    {
      id: "analysis",
      label: t("viewer2d.menu.analysis"),
      items: [
        { label: t("viewer2d.menu.histogram"), onClick: () => actions.openHistogram(), testId: "menu-histogram" },
        { label: t("vi.menu"), onClick: () => actions.openValueInspector(), testId: "menu-value-inspector" },
        ...(findingsUi.available ? [{ label: t("findings.menu"), onClick: toggleFindingsPanel, checked: findingsUi.open, testId: "menu-ai-findings" }] : []),
        { label: `${t("fourier.menu")}…`, onClick: () => actions.openFourier(), testId: "menu-fourier" },
        { label: `${t("texture.menu")}…`, onClick: () => actions.openTexture() },
        { label: `${t("filterImg.menu")}…`, onClick: () => actions.openFilterImage(), testId: "menu-filter-image" },
        { label: `${t("filterLayer.menu")}…`, onClick: () => actions.openFilterLayers(), testId: "menu-filter-layers" },
        { label: `${t("glam.menu")}…`, onClick: () => actions.openGlamAnalysis() },
        { label: `${t("roiFeat.menu")}…`, onClick: () => actions.openRoiFeatures(), testId: "menu-roi-features" },
        { label: `${t("roiFeat.maxSection.menu")}…`, onClick: () => actions.openMaxSection(), testId: "menu-max-section" },
        { label: `${t("ibsi.menu")}…`, onClick: () => actions.openIbsiCheck(), testId: "menu-ibsi-check" },
        ...(isDemo ? [] : [{ label: t("viewer2d.menu.imagej"), onClick: () => actions.bridgeImageJ() }]),
        // 解析メニューは本体機能の並びなので、プラグイン由来は**必ず見分けられる形**で出す
        // （区切り線で分け、ラベルに印を付ける）。プラグインメニューに出ていたときは
        // 「そこに在ること」自体が出所の表示だったが、ここではそれが効かない。
        // 設計: fw/subtraction-design.md §15.8。
        ...(isDemo
          ? []
          : pluginGroups.analysis.map((p, i) => ({
              label: `${p.label}${t("viewer2d.menu.pluginSuffix")}`,
              onClick: p.onClick,
              separatorBefore: i === 0,
              testId: `plugin-analysis-item-${p.id}`,
            }))),
        // AI 系のプラグインは 1 つのサブメニューに束ねる（増えても解析メニューが伸びない）。
        // 中身はすべてプラグインなので印も付ける。
        ...(isDemo || pluginGroups.ai.length === 0
          ? []
          : [
              {
                label: t("viewer2d.menu.ai"),
                separatorBefore: true,
                testId: "viewer2d-menu-ai",
                submenu: pluginGroups.ai.map((p) => ({
                  label: `${p.label}${t("viewer2d.menu.pluginSuffix")}`,
                  onClick: p.onClick,
                  testId: `plugin-ai-item-${p.id}`,
                })),
              },
            ]),
      ],
    },
    {
      id: "plugins",
      label: t("viewer2d.menu.plugins"),
      items: isDemo
        ? [{ label: t("viewer2d.menu.pluginsNone"), onClick: () => actions.comingSoon(t("viewer2d.menu.plugins")) }]
        : pluginGroups.plugins.length
          // testId は automator が個別プラグインを掴むため（表示名はプラグイン任せで安定しない）。
          ? pluginGroups.plugins.map((p) => ({ label: p.label, onClick: p.onClick, testId: `plugin-item-${p.id}` }))
          : [{ label: t("viewer2d.menu.pluginsNone"), onClick: () => actions.comingSoon(t("viewer2d.menu.plugins")) }],
    },
    {
      id: "system",
      label: t("main.menu.system"),
      items: isDemo
        ? []
        : [
            { label: t("system.log"), onClick: () => openLogViewer() },
            { label: t("system.memoryMonitor"), onClick: () => void openMemoryMonitor(t) },
          ],
    },
    { id: "window", label: t("main.menu.window"), items: windowItems ?? [] },
    {
      id: "help",
      label: t("main.menu.help"),
      items: [
        ...(isDesktop() ? [{ label: updateMenuLabel(t, t("help.update"), updateState), onClick: () => void runUpdateCheck(true), testId: "menu-item-update" }] : []),
        { label: t("help.community"), onClick: () => openUsersCommunity() },
        { label: t("help.contact"), onClick: () => openDeveloperContact() },
        { label: t("help.terms"), onClick: () => openResearchUseTerms() },
        { label: t("help.uninstall"), onClick: () => openUninstallGuide() },
      ],
    },
  ];
  const visibleMenus = menus.filter((m) => m.items.length > 0);

  return (
    <div style={bar}>
      {visibleMenus.map((m) => (
        <div key={m.id} style={{ position: "relative" }}>
          <button
            data-testid={`viewer2d-menu-${m.id}`}
            onClick={(e) => {
              e.stopPropagation();
              const r = e.currentTarget.getBoundingClientRect();
              setAnchor({ left: r.left, top: r.bottom });
              setOpen(open === m.id ? null : m.id);
            }}
            style={{ ...menuBtn, background: open === m.id ? "#e6effa" : "transparent" }}
          >
            {m.label}
          </button>
          {/* body へ出す: 画面の根の要素（position: fixed）が重なり順の文脈を作るので、中に置くと、body に置いたプラグインの窓（z-index 8000）の下に隠れる。 */}
          {open === m.id && createPortal(
            <div data-testid="viewer2d-dropdown" style={{ ...dropdown, position: "fixed", left: anchor.left, top: anchor.top }} onClick={(e) => e.stopPropagation()}>
              {m.items.map((it) => (
                <MenuRow key={it.label} it={it} onClose={() => setOpen(null)} />
              ))}
            </div>,
            document.body,
          )}
        </div>
      ))}
    </div>
  );
}

/**
 * ドロップダウン 1 行。submenu があればホバーで右にフライアウト展開。
 * 右に入りきらないとき（右端の「解析」メニューの AI など）は左に開く。
 */
function MenuRow({ it, onClose }: { it: MenuItem; onClose: () => void }) {
  const [hover, setHover] = useState(false);
  const [openLeft, setOpenLeft] = useState(false);
  const sep = it.separatorBefore ? <div style={separator} /> : null;
  if (it.render) {
    return (
      <>
        {sep}
        {it.render(onClose)}
      </>
    );
  }
  if (it.submenu) {
    return (
      <>
        {sep}
        <div
          data-testid={it.testId}
          style={{ position: "relative" }}
          onMouseEnter={(e) => {
            setOpenLeft(e.currentTarget.getBoundingClientRect().right + FLYOUT_MIN_WIDTH > window.innerWidth);
            setHover(true);
          }}
          onMouseLeave={() => setHover(false)}
        >
          <button style={{ ...item, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span>{it.label}</span>
            <span style={{ marginLeft: 12, color: "#8a97a4" }}>▸</span>
          </button>
          {hover && (
            <div style={{ ...dropdown, top: -4, ...(openLeft ? { left: "auto", right: "100%" } : { left: "100%" }) }}>
              {it.submenu.map((sub) => (
                <MenuRow key={sub.label} it={sub} onClose={onClose} />
              ))}
            </div>
          )}
        </div>
      </>
    );
  }
  return (
    <>
      {sep}
      <button
        data-testid={it.testId}
        disabled={it.disabled}
        title={it.title}
        onClick={() => { onClose(); if (!it.disabled) it.onClick?.(); }}
        style={it.disabled ? { ...item, color: "#aab2bb", cursor: "default" } : item}
      >
        {it.checked ? "✓ " : ""}{it.label}
      </button>
    </>
  );
}

const bar: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 2,
  padding: "1px 6px",
  borderBottom: "1px solid #e6eaee",
  background: "#fff",
  fontSize: 13,
};
const menuBtn: React.CSSProperties = { border: "none", borderRadius: 5, padding: "4px 12px", cursor: "pointer", fontSize: 13 };
const FLYOUT_MIN_WIDTH = 200;
const dropdown: React.CSSProperties = {
  position: "absolute", top: "100%", left: 0, minWidth: FLYOUT_MIN_WIDTH, background: "#fff",
  border: "1px solid #dfe3e8", borderRadius: 6, boxShadow: "0 6px 20px rgba(0,0,0,0.15)", padding: 4, zIndex: 8100, // プラグインの窓（8000）より上。窓が重なっても項目を押せる
};
const item: React.CSSProperties = {
  display: "block", width: "100%", textAlign: "left", border: "none", background: "transparent",
  padding: "7px 10px", borderRadius: 5, fontSize: 13, color: "#222", cursor: "pointer",
};
const separator: React.CSSProperties = { height: 1, background: "#e6eaee", margin: "4px 6px" };

/**
 * レイアウトの任意 行×列 入力フォーム（サブメニュー末尾に埋め込む）。
 * 適用でメニューを閉じる。行/列は 1–12 に丸める。
 */
function LayoutCustomForm({
  actions,
  rows,
  cols,
  close,
}: {
  actions: ViewerActions;
  rows: number;
  cols: number;
  close: () => void;
}) {
  const { t } = useI18n();
  const [r, setR] = useState(rows > 0 ? rows : 2);
  const [c, setC] = useState(cols > 0 ? cols : 2);
  const apply = () => {
    const rr = Math.max(1, Math.min(12, Math.floor(r) || 1));
    const cc = Math.max(1, Math.min(12, Math.floor(c) || 1));
    actions.setLayoutGrid(rr, cc);
    close();
  };
  return (
    <div style={customForm} onClick={(e) => e.stopPropagation()}>
      <input
        type="number"
        min={1}
        max={12}
        value={r}
        onChange={(e) => setR(Number(e.target.value))}
        onKeyDown={(e) => { if (e.key === "Enter") apply(); }}
        style={miniInput}
        aria-label={t("viewer2d.layout.rows")}
        title={t("viewer2d.layout.rows")}
      />
      <span style={{ color: "#8a97a4" }}>×</span>
      <input
        type="number"
        min={1}
        max={12}
        value={c}
        onChange={(e) => setC(Number(e.target.value))}
        onKeyDown={(e) => { if (e.key === "Enter") apply(); }}
        style={miniInput}
        aria-label={t("viewer2d.layout.colsN")}
        title={t("viewer2d.layout.colsN")}
      />
      <button onClick={apply} style={applyBtn}>{t("viewer2d.layout.apply")}</button>
    </div>
  );
}

const customForm: React.CSSProperties = {
  display: "flex", alignItems: "center", gap: 5, padding: "5px 10px",
};
const miniInput: React.CSSProperties = {
  width: 46, border: "1px solid #cdd5de", borderRadius: 4, fontSize: 13, padding: "2px 4px", textAlign: "center",
};
const applyBtn: React.CSSProperties = {
  border: "1px solid #0b5cad", borderRadius: 5, background: "#0b5cad", color: "#fff",
  cursor: "pointer", fontSize: 12, padding: "3px 12px",
};
