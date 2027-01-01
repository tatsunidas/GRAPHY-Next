/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { useI18n } from "../i18n/i18n";
import { ToolIcon } from "../icons/ToolIcon";
import { UI_ICON_FILES } from "../icons/toolIcons";
import { ToolbarCustomizeDialog } from "../toolbar/ToolbarCustomizeDialog";
import { useToolbarPrefs, visibleEntries, type ToolbarEntry } from "../toolbar/toolbarConfig";

export type ViewerKind = "2d" | "3d" | "mpr" | "slicer" | "virtualendo" | "qr" | "computejobs" | "assistant";
export type ToolKind =
  | "export"
  | "send"
  | "nonDicomImport"
  | "anonymizer"
  | "tagExtractor"
  | "seriesExtractor"
  | "tagViewer"
  | "report"
  | "reportManager"
  | "aiReview"
  /** 被ばく線量レポート（RDSR）。fw/angio-design.md §14.2 */
  | "dose"
  /** 解析タスク・ランチャー。fw/angio-design.md §21.2（A13-2） */
  | "taskLauncher"
  /** URL を指定して取り込む（standalone のみ）。fw/dicom-data-layer.md §4.4 */
  | "urlImport";

interface MainToolbarItem extends ToolbarEntry {
  group: "data" | "viewer" | "end";
  /** アイコン未整備の項目のフォールバック絵文字。 */
  icon: string;
  iconFile?: string;
  label: string;
  onClick: () => void;
  testId?: string;
}

export function Toolbar({
  isStandalone,
  canImport,
  isDemo,
  onImport,
  onRefresh,
  onOpenDb,
  onOpenTool,
  onOpenViewer,
  onOpenSettings,
  onOpenHelp,
  emrOpen,
  customizeOpen,
  onCustomizeOpenChange,
}: {
  isStandalone: boolean;
  canImport: boolean;
  /** 公開デモ（backendが該当APIを403にする）。Export/Anonymizer/SeriesExtractor/QRボタンを隠す。 */
  isDemo: boolean;
  onImport: () => void;
  onRefresh: () => void;
  onOpenDb: () => void;
  onOpenTool: (kind: ToolKind) => void;
  onOpenViewer: (kind: ViewerKind) => void;
  onOpenSettings: () => void;
  onOpenHelp: () => void;
  /** 電子カルテの患者を開く（standalone で電子カルテ連携が有効なときだけ渡す）。 */
  emrOpen?: { onClick: () => void };
  customizeOpen: boolean;
  onCustomizeOpenChange: (open: boolean) => void;
}) {
  const { t } = useI18n();
  const prefs = useToolbarPrefs("main");
  const item = (
    id: string,
    group: MainToolbarItem["group"],
    icon: string,
    iconFile: string | undefined,
    label: string,
    onClick: () => void,
    extra: { testId?: string; available?: boolean; fixed?: boolean } = {},
  ): MainToolbarItem => ({ id, group, icon, iconFile, label, onClick, available: true, ...extra });
  // 既定の並び。id は利用者の設定に保存されるので変えない。ここに足す項目は、メニューからも使えるようにする。
  const items: MainToolbarItem[] = [
    item("import", "data", "📁", UI_ICON_FILES.import, t("main.import.action"), onImport, { available: canImport }),
    item("export", "data", "📤", UI_ICON_FILES.export, t("main.toolbar.export"), () => onOpenTool("export"), { available: !isDemo }),
    item("send", "data", "📡", UI_ICON_FILES.send, t("main.toolbar.send"), () => onOpenTool("send")),
    item("nonDicomImport", "data", "🎞", UI_ICON_FILES.nonDicomImport, t("main.toolbar.nonDicomImport"), () => onOpenTool("nonDicomImport")),
    item("anonymizer", "data", "🕶", UI_ICON_FILES.anonymizer, t("main.toolbar.anonymizer"), () => onOpenTool("anonymizer"), { testId: "toolbar-anonymizer-btn", available: !isDemo }),
    item("tagExtractor", "data", "🏷", UI_ICON_FILES.tagExtractor, t("main.toolbar.tagExtractor"), () => onOpenTool("tagExtractor"), { testId: "toolbar-tag-extractor-btn" }),
    item("tagViewer", "data", "🔖", UI_ICON_FILES.tagViewer, t("main.toolbar.tagViewer"), () => onOpenTool("tagViewer"), { testId: "toolbar-tag-viewer-btn" }),
    item("seriesExtractor", "data", "🧬", UI_ICON_FILES.seriesExtractor, t("main.toolbar.seriesExtractor"), () => onOpenTool("seriesExtractor"), { testId: "toolbar-series-extractor-btn", available: !isDemo }),
    item("report", "data", "📝", undefined, t("main.toolbar.report"), () => onOpenTool("report"), { testId: "report-toolbar-button" }),
    item("reportManager", "data", "🗂", undefined, t("main.toolbar.reportManager"), () => onOpenTool("reportManager")),
    item("refresh", "data", "🔄", UI_ICON_FILES.refresh, t("main.toolbar.refresh"), onRefresh),
    item("db", "data", "🗄", UI_ICON_FILES.db, t("app.btn.dbTitle"), onOpenDb, { available: isStandalone }),
    item("qr", "viewer", "🔎", UI_ICON_FILES.qr, t("qr.title"), () => onOpenViewer("qr"), { available: !isDemo }),
    item("viewer2d", "viewer", "🖼", UI_ICON_FILES.viewer2d, t("main.toolbar.viewer2d"), () => onOpenViewer("2d"), { testId: "viewer2d-toolbar-button" }),
    item("emr", "viewer", "🏥", undefined, t("emr.open.button"), () => emrOpen?.onClick(), { testId: "emr-open-button", available: !!emrOpen }),
    item("viewer3d", "viewer", "🧊", UI_ICON_FILES.viewer3d, t("main.toolbar.viewer3d"), () => onOpenViewer("3d"), { testId: "viewer3d-toolbar-button" }),
    // MPR とショートカット一覧は、適切なアイコンが無いためグリフを使う
    item("mpr", "viewer", "➕", undefined, t("main.toolbar.mpr"), () => onOpenViewer("mpr"), { testId: "mpr-toolbar-button" }),
    item("slicer", "viewer", "🔪", UI_ICON_FILES.slicer, t("main.toolbar.slicer"), () => onOpenViewer("slicer"), { testId: "slicer-toolbar-button" }),
    item("help", "end", "⌨", undefined, t("sc.title"), onOpenHelp),
    item("settings", "end", "⚙", UI_ICON_FILES.settings, t("app.btn.settingsTitle"), onOpenSettings, { fixed: true }),
  ];
  const shown = visibleEntries(items, prefs);
  const group = (g: MainToolbarItem["group"]) =>
    shown
      .filter((i) => i.group === g)
      .map((i) => <ToolButton key={i.id} testId={i.testId} icon={i.icon} iconFile={i.iconFile} label={i.label} onClick={i.onClick} />);

  return (
    <>
      <div
        style={bar}
        data-testid="main-toolbar"
        onContextMenu={(e) => {
          e.preventDefault();
          onCustomizeOpenChange(true);
        }}
      >
        {group("data")}
        <span style={sep} />
        {group("viewer")}
        <div style={{ flex: 1 }} />
        {group("end")}
      </div>
      {customizeOpen && (
        <ToolbarCustomizeDialog
          toolbar="main"
          items={items}
          groupLabels={{ data: t("toolbarCustom.group.data"), viewer: t("toolbarCustom.group.viewer"), end: t("toolbarCustom.group.end") }}
          onClose={() => onCustomizeOpenChange(false)}
        />
      )}
    </>
  );
}

function ToolButton({
  icon,
  iconFile,
  label,
  onClick,
  testId,
}: {
  /** アイコン未整備ボタン用のフォールバック絵文字。 */
  icon: string;
  /** tools/ 配下の PNG ファイル名（指定時はこちらを優先表示）。 */
  iconFile?: string;
  label: string;
  onClick: () => void;
  /** E2E検証(automator)用の安定セレクタ。 */
  testId?: string;
}) {
  return (
    <button data-testid={testId} onClick={onClick} title={label} style={btn}>
      {iconFile ? <ToolIcon file={iconFile} size={16} /> : <span style={{ fontSize: 15 }}>{icon}</span>}
      <span style={{ fontSize: 12 }}>{label}</span>
    </button>
  );
}

const bar: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  flexWrap: "wrap",
  gap: 4,
  padding: "6px 10px",
  borderBottom: "1px solid #e6eaee",
  background: "#f7f9fb",
};
const sep: React.CSSProperties = { width: 1, alignSelf: "stretch", background: "#dde4ea", margin: "2px 4px" };
const btn: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 6,
  border: "1px solid #d7dde3",
  borderRadius: 7,
  background: "#fff",
  padding: "5px 10px",
  cursor: "pointer",
};
