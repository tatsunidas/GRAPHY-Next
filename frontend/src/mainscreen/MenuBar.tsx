/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { useEffect, useState } from "react";
import { type ToolKind, type ViewerKind } from "./Toolbar";
import { useI18n } from "../i18n/i18n";
import { usePluginMenu, runPluginBackend } from "../plugins/pluginRegistry";
import { deletePluginStore, loadPluginStore, savePluginStore } from "../plugins/pluginStore";
import { openPluginWindow } from "../plugins/pluginWindowApi";
import { mainScreenVolumeApi } from "../plugins/pluginMainVolumeApi";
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
import { fetchAiResults } from "../aireview/api";

interface MenuItem {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  /** 押せない理由など、項目に添える説明（ホバーで出る）。 */
  title?: string;
  /** E2E検証(automator)用の安定セレクタ。翻訳テキストに依存させたくない項目にのみ付与する。 */
  testId?: string;
}

export function MenuBar({
  isStandalone,
  canImport,
  isDemo,
  selectedStudyUid,
  onImport,
  onOpenTool,
  onOpenViewer,
  onOpenSettings,
  onOpenDb,
  onOpenHelp,
  onRefresh,
  onCustomizeToolbar,
  onOpenMobileUi,
  niftiExport,
  emrOpen,
}: {
  isStandalone: boolean;
  canImport: boolean;
  /** 公開デモ（backendが該当APIを403にする）。Export/Anonymizer/SeriesExtractor/QR/プラグイン実行/
   * システムログ・メモリモニタのメニュー項目を隠す。 */
  isDemo: boolean;
  selectedStudyUid: string | null;
  onImport: () => void;
  onOpenTool: (kind: ToolKind) => void;
  onOpenViewer: (kind: ViewerKind) => void;
  onOpenSettings: () => void;
  onOpenDb: () => void;
  onOpenHelp: () => void;
  /** 一覧の読み直し（ツールバーの「更新」と同じ。ツールバーで隠しても使えるように置く）。 */
  onRefresh: () => void;
  onCustomizeToolbar: () => void;
  /** モバイル UI（`#mobile`）への手動切替。渡されなければ項目を出さない。 */
  onOpenMobileUi?: () => void;
  /** ［ファイル］→「NIfTI で書き出し…」。渡されなければ項目を出さない（公開デモ等）。理由があれば押せない。 */
  niftiExport?: { onClick: () => void; disabledReason: string | null };
  /** ［ファイル］→「電子カルテの患者を開く」。電子カルテ連携が有効なときだけ渡す。 */
  emrOpen?: { onClick: () => void };
}) {
  const { t, locale } = useI18n();
  const updateState = useUpdateState();
  const pluginItems = usePluginMenu("mainscreen.menu", (m) => ({
    surface: "mainscreen.menu",
    pluginId: m.id,
    t,
    // プラグインが自前の文言を持つ場合の言語判定に使う（`t()` は本体のキーしか引けない）。
    locale,
    notify: (msg) => window.alert(msg),
    runBackend: (payload) => runPluginBackend(m.id, payload),
    selectedStudyUid,
    // H10: ボリュームの読み込み（タイルが無いので studyUid は必須）
    ...mainScreenVolumeApi(isStandalone ? "standalone" : "web"),
    // H42: 窓と保存領域（2D ビューアの H30・H8 と同じ実装）。メイン画面には表示中の患者が無いので、
    // 保存領域の patientKey はプラグインが必ず渡す（型で必須にしてある）。
    openWindow: (opts) =>
      openPluginWindow(
        { id: m.id, name: m.name },
        // 出所の表示は本体が入れる。プラグインからは消せない
        { ...opts, originLabel: t("viewer2d.plugin.overlayLabel", { name: m.name }), closeLabel: t("common.close"), keepOpenLabel: t("pluginWindow.keepOpen"), minimizeLabel: t("pluginWindow.minimize"), maximizeLabel: t("pluginWindow.maximize"), restoreLabel: t("pluginWindow.restore") },
      ),
    loadStore: (patientKey) => loadPluginStore(m.id, patientKey),
    saveStore: (json, opts) => savePluginStore(m.id, opts.patientKey, json, opts.version ?? null),
    deleteStore: (patientKey) => deletePluginStore(m.id, patientKey),
  }));
  const windowItems = useWindowMenu(t);
  const [open, setOpen] = useState<string | null>(null);
  // AI 結果の確認は、この PC の保管庫を読むので standalone だけ
  const aiReviewAvailable = isStandalone && !isDemo;
  const [unreviewed, setUnreviewed] = useState(0);
  // 件数は［機能］を開いたときに読む（起動時に保存ファイルを読みに行かない）
  useEffect(() => {
    if (open !== "function" || !aiReviewAvailable) return;
    let cancelled = false;
    fetchAiResults(true)
      .then((l) => !cancelled && setUnreviewed(l.results.length))
      .catch(() => !cancelled && setUnreviewed(0));
    return () => {
      cancelled = true;
    };
  }, [open, aiReviewAvailable]);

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
        { label: t("main.import.action"), onClick: onImport, disabled: !canImport },
        { label: t("urlImport.action"), onClick: () => onOpenTool("urlImport"), disabled: !canImport, testId: "menu-item-url-import" },
        ...(isDemo ? [] : [{ label: t("main.toolbar.export"), onClick: () => onOpenTool("export") }]),
        ...(niftiExport
          ? [{
              label: t("niftiExport.menu"),
              onClick: niftiExport.onClick,
              disabled: niftiExport.disabledReason !== null,
              title: niftiExport.disabledReason ?? t("niftiExport.menuHint"),
              testId: "menu-item-nifti-export",
            }]
          : []),
        ...(emrOpen
          ? [{ label: t("emr.open.button"), onClick: emrOpen.onClick, title: t("emr.open.hint"), testId: "menu-item-emr-open" }]
          : []),
        { label: t("main.toolbar.send"), onClick: () => onOpenTool("send"), testId: "menu-item-send" },
        ...(isDemo ? [] : [{ label: t("qr.title"), onClick: () => onOpenViewer("qr") }]),
        { label: t("main.toolbar.nonDicomImport"), onClick: () => onOpenTool("nonDicomImport") },
        // 終了はデスクトップのみ（web ではブラウザのタブを閉じる）。実行中の処理があれば main が確認する
        ...(isDesktop() ? [{ label: t("main.menu.exit"), onClick: () => void desktop()?.requestQuit?.(), testId: "menu-item-exit" }] : []),
      ],
    },
    {
      id: "function",
      label: t("main.menu.function"),
      items: [
        ...(isDemo ? [] : [{ label: t("main.toolbar.anonymizer"), onClick: () => onOpenTool("anonymizer") }]),
        { label: t("main.toolbar.tagExtractor"), onClick: () => onOpenTool("tagExtractor") },
        { label: t("main.toolbar.tagViewer"), onClick: () => onOpenTool("tagViewer") },
        ...(isDemo ? [] : [{ label: t("main.toolbar.seriesExtractor"), onClick: () => onOpenTool("seriesExtractor") }]),
        // 解析タスクの入口（A13-2）。2D ビューアのボタンからの導線は残したままの*追加*の入口。
        { label: t("xa.task.title"), onClick: () => onOpenTool("taskLauncher"), testId: "menu-item-task-launcher" },
        { label: t("main.toolbar.report"), onClick: () => onOpenTool("report") },
        { label: t("main.toolbar.reportManager"), onClick: () => onOpenTool("reportManager") },
        { label: t("dose.title"), onClick: () => onOpenTool("dose"), testId: "menu-item-dose" },
        ...(aiReviewAvailable
          ? [{
              label: unreviewed > 0 ? t("aiReview.menuCount", { n: unreviewed }) : t("aiReview.menu"),
              onClick: () => onOpenTool("aiReview"),
              testId: "menu-item-ai-review",
            }]
          : []),
      ],
    },
    {
      id: "image",
      label: t("main.menu.view"),
      items: [
        { label: t("main.toolbar.viewer2d"), onClick: () => onOpenViewer("2d") },
        { label: t("main.toolbar.viewer3d"), onClick: () => onOpenViewer("3d") },
        { label: t("main.toolbar.mpr"), onClick: () => onOpenViewer("mpr") },
        { label: t("main.toolbar.slicer"), onClick: () => onOpenViewer("slicer") },
        { label: t("virtualEndo.title"), onClick: () => onOpenViewer("virtualendo"), testId: "menu-item-virtualendo" },
        { label: t("main.toolbar.refresh"), onClick: onRefresh, testId: "menu-item-refresh" },
        { label: t("toolbarCustom.menu"), onClick: onCustomizeToolbar, testId: "menu-item-toolbar-custom" },
      ],
    },
    {
      id: "plugins",
      label: t("main.menu.plugins"),
      items: isDemo
        ? [{ label: t("main.menu.pluginsNone"), onClick: () => {}, disabled: true }]
        : pluginItems.length
          ? pluginItems.map((p) => ({ label: p.label, onClick: p.onClick, testId: `plugin-item-${p.id}` }))
          : [{ label: t("main.menu.pluginsNone"), onClick: () => {}, disabled: true }],
    },
    {
      id: "system",
      label: t("main.menu.system"),
      items: [
        { label: t("app.btn.settingsTitle"), onClick: onOpenSettings, testId: "menu-item-settings" },
        { label: t("app.btn.dbTitle"), onClick: onOpenDb, disabled: !isStandalone, testId: "menu-item-dbadmin" },
        ...(isStandalone && !isDemo
          ? [{ label: t("assistant.menu"), onClick: () => onOpenViewer("assistant"), testId: "menu-item-assistant" }]
          : []),
        ...(isStandalone && !isDemo
          ? [{ label: t("computeJobs.menu"), onClick: () => onOpenViewer("computejobs"), testId: "menu-item-compute-jobs" }]
          : []),
        ...(isDemo
          ? []
          : [
              { label: t("system.log"), onClick: openLogViewer },
              { label: t("system.memoryMonitor"), onClick: () => void openMemoryMonitor(t) },
            ]),
        // モバイル UI への切替は web モードのみ（standalone は対象外。fw/mobile-ui-design.md §7）。
        ...(!isStandalone && onOpenMobileUi
          ? [{ label: t("mobile.switchToMobile"), onClick: onOpenMobileUi, testId: "menu-item-mobile-ui" }]
          : []),
      ],
    },
    // Window メニューはデスクトップのみ（web ではブラウザが窓を管理する）
    ...(windowItems ? [{ id: "window", label: t("main.menu.window"), items: windowItems }] : []),
    {
      id: "help",
      label: t("main.menu.help"),
      items: [
        { label: t("sc.title"), onClick: onOpenHelp },
        ...(isDesktop() ? [{ label: updateMenuLabel(t, t("help.update"), updateState), onClick: () => void runUpdateCheck(true), testId: "menu-item-update" }] : []),
        { label: t("help.community"), onClick: openUsersCommunity },
        { label: t("help.contact"), onClick: openDeveloperContact },
        { label: t("help.terms"), onClick: openResearchUseTerms },
        { label: t("help.uninstall"), onClick: openUninstallGuide },
      ],
    },
  ];

  return (
    <div style={bar}>
      {menus.map((m) => (
        <div key={m.id} style={{ position: "relative" }}>
          <button
            data-testid={`mainscreen-menu-${m.id}`}
            onClick={(e) => {
              e.stopPropagation();
              setOpen(open === m.id ? null : m.id);
            }}
            style={{ ...menuBtn, background: open === m.id ? "#e6effa" : "transparent" }}
          >
            {m.label}
          </button>
          {open === m.id && (
            <div style={dropdown} onClick={(e) => e.stopPropagation()}>
              {m.items.map((it) => (
                <button
                  key={it.testId ?? it.label}
                  data-testid={it.testId}
                  disabled={it.disabled}
                  title={it.title}
                  onClick={() => {
                    setOpen(null);
                    if (!it.disabled) it.onClick();
                  }}
                  style={{ ...item, color: it.disabled ? "#aab2bb" : "#222", cursor: it.disabled ? "default" : "pointer" }}
                >
                  {it.label}
                </button>
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

const bar: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 2,
  padding: "2px 8px",
  borderBottom: "1px solid #e6eaee",
  background: "#fff",
  fontSize: 13,
};
const menuBtn: React.CSSProperties = {
  border: "none",
  borderRadius: 5,
  padding: "5px 12px",
  cursor: "pointer",
  fontSize: 13,
};
const dropdown: React.CSSProperties = {
  position: "absolute",
  top: "100%",
  left: 0,
  minWidth: 200,
  background: "#fff",
  border: "1px solid #dfe3e8",
  borderRadius: 6,
  boxShadow: "0 6px 20px rgba(0,0,0,0.15)",
  padding: 4,
  zIndex: 50,
};
const item: React.CSSProperties = {
  display: "block",
  width: "100%",
  textAlign: "left",
  border: "none",
  background: "transparent",
  padding: "7px 10px",
  borderRadius: 5,
  fontSize: 13,
};
