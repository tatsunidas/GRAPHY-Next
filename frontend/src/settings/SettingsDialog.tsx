/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { useEffect, useState } from "react";
import { SETTINGS_REGISTRY, type CategoryDef, type FieldDef } from "./registry";
import { fetchSettings, saveSettings, type SettingsMap } from "./settingsApi";
import { OverlayConfigPanel } from "./OverlayConfigPanel";
import { RemoteAePanel } from "./RemoteAePanel";
import { AboutPanel } from "./AboutPanel";
import { MonitorQcPanel } from "./MonitorQcPanel";
import { WheelDiagnosticsPanel } from "./WheelDiagnosticsPanel";
import { RenderEnvPanel } from "./RenderEnvPanel";
import { PluginManagerPanel } from "./PluginManagerPanel";
import { AiModelsPanel } from "./AiModelsPanel";
import { notifyOperatorChanged } from "../operator/operator";
import { AiPanel } from "./AiPanel";
import { ComputePanel } from "./ComputePanel";
import { McpPanel } from "./McpPanel";
import { UsagePanel } from "./UsagePanel";
import { DbFolderPanel } from "./DbFolderPanel";
import { GdrivePanel } from "./GdrivePanel";
import { ImportWatchPanel } from "./ImportWatchPanel";
import { ImportParallelismField } from "./ImportParallelismField";
import { RetentionPanel } from "./RetentionPanel";
import { PrefetchPanel } from "./PrefetchPanel";
import { RecipePanel } from "./RecipePanel";
import { EmrPanel } from "./EmrPanel";
import { FacilityPanel } from "./FacilityPanel";
import { isDesktop } from "../desktopBridge";
import { fetchLutNames } from "../api";
import { useI18n, type Locale, type TFn } from "../i18n/i18n";
import { getDateFormat, getTimeFormat, setDateFormat, setTimeFormat, type DateFormat, type TimeFormat } from "../i18n/dateFormat";
import { markRestartRequired } from "../restartRequiredEvents";
import { changeMouseBindings, isMouseSettingKey, parseMouseBindings } from "../viewer/mouseBindings";

/** 変更が SCP リスナー（自局 AE）に反映されるのにアプリ再起動が要るキー。 */
const RESTART_REQUIRED_KEYS = new Set([
  "dicom.localAeTitle",
  "dicom.localAePort",
  "dicom.localAeBindAddress",
  "dicom.scpQrEnabled",
]);

export function SettingsDialog({
  open,
  onClose,
  initialCategoryId,
}: {
  open: boolean;
  onClose: () => void;
  /** 開いた時点で選んでおくカテゴリ（他画面からの呼び出し用）。無ければ前回のまま。 */
  initialCategoryId?: string;
}) {
  const { t, locale, setLocale } = useI18n();
  const [map, setMap] = useState<SettingsMap>({});
  const [selectedId, setSelectedId] = useState<string>(SETTINGS_REGISTRY[0]?.id ?? "");
  const [error, setError] = useState<string | null>(null);
  const [, setFmtTick] = useState(0); // 書式の保存は localStorage。選択の表示を更新するための再描画

  useEffect(() => {
    if (!open) return;
    if (initialCategoryId && SETTINGS_REGISTRY.some((c) => c.id === initialCategoryId)) {
      setSelectedId(initialCategoryId);
    }
    setError(null);
    fetchSettings()
      .then(setMap)
      .catch((e: unknown) => setError(String(e)));
  }, [open]);

  if (!open) return null;

  const category = SETTINGS_REGISTRY.find((c) => c.id === selectedId) ?? SETTINGS_REGISTRY[0];

  const update = (field: FieldDef, value: string) => {
    // 言語は i18n コンテキスト直結（即時切替）
    if (field.key === "general.language") {
      setLocale(value as Locale);
      return;
    }
    // 日付・時刻の書式は localStorage（開いている全画面へ変更イベントで届く）。DICOM の値は変えない
    if (field.key === "general.dateFormat") {
      setDateFormat(value as DateFormat);
      setFmtTick((n) => n + 1);
      return;
    }
    if (field.key === "general.timeFormat") {
      setTimeFormat(value as TimeFormat);
      setFmtTick((n) => n + 1);
      return;
    }
    // 中・右ボタンのツール: 開いている 2D・動画ビューアへ（別ウィンドウも）即時に届け、設定へ保存する
    if (isMouseSettingKey(field.key)) {
      const next = parseMouseBindings({ ...map, [field.key]: value });
      setMap((prev) => ({ ...prev, [field.key]: value }));
      changeMouseBindings(next).catch((e: unknown) => setError(String(e)));
      return;
    }
    // デバッグモードは frontend logger 用に localStorage も即時更新（backend へも保存し DEBUG 切替）
    if (field.key === "general.debugMode") {
      try {
        localStorage.setItem("graphy.debug", value);
      } catch {
        // localStorage 不可でも backend 保存は続行
      }
    }
    if (RESTART_REQUIRED_KEYS.has(field.key) && value !== valueOf(field)) {
      markRestartRequired();
    }
    setMap((prev) => ({ ...prev, [field.key]: value }));
    saveSettings({ [field.key]: value }).catch((e: unknown) => setError(String(e)));
    if (field.key.startsWith("operator.")) notifyOperatorChanged({ [field.key]: value });
  };

  const valueOf = (field: FieldDef): string => {
    if (field.key === "general.language") return locale;
    if (field.key === "general.dateFormat") return getDateFormat();
    if (field.key === "general.timeFormat") return getTimeFormat();
    if (field.key === "general.debugMode") {
      try {
        return localStorage.getItem("graphy.debug") === "true" ? "true" : "false";
      } catch {
        return "false";
      }
    }
    return map[field.key] ?? String(field.default);
  };

  return (
    <div style={overlay}>
      <div data-testid="settings-dialog" style={dialog} onClick={(e) => e.stopPropagation()}>
        <div style={header}>
          <span style={{ fontWeight: 700 }}>{t("settings.title")}</span>
          <button data-testid="dialog-close-button" style={closeBtn} onClick={onClose} aria-label={t("common.close")}>
            ✕
          </button>
        </div>

        {error && <div style={{ color: "#b00020", padding: "6px 16px" }}>{t("settings.saveError", { error })}</div>}

        <div style={body}>
          <nav style={sidebar}>
            {SETTINGS_REGISTRY.map((c: CategoryDef) => (
              <button
                key={c.id}
                data-testid={`settings-cat-${c.id}`}
                onClick={() => setSelectedId(c.id)}
                style={{
                  ...navItem,
                  background: c.id === selectedId ? "#e6effa" : "transparent",
                  color: c.id === selectedId ? "#0b5cad" : "#222",
                  fontWeight: c.id === selectedId ? 600 : 400,
                }}
              >
                <span style={{ width: 20, display: "inline-block" }}>{c.icon ?? "•"}</span>
                {t(c.labelKey)}
              </button>
            ))}
          </nav>

          <div style={panel}>
            <h2 style={{ fontSize: 18, margin: "0 0 12px" }}>{t(category.labelKey)}</h2>
            {category.id === "security" ? (
              <SecurityPanel t={t} />
            ) : category.id === "overlay" ? (
              <OverlayConfigPanel />
            ) : category.id === "dicomSend" ? (
              <RemoteAePanel />
            ) : category.id === "monitor" ? (
              <MonitorQcPanel />
            ) : category.id === "renderEnv" ? (
              <RenderEnvPanel />
            ) : category.id === "importWatch" ? (
              <>
                <ImportWatchPanel />
                <ImportParallelismField />
              </>
            ) : category.id === "retention" ? (
              <RetentionPanel />
            ) : category.id === "prefetch" ? (
              <PrefetchPanel />
            ) : category.id === "recipe" ? (
              <RecipePanel />
            ) : category.id === "emr" ? (
              <EmrPanel />
            ) : category.id === "facility" ? (
              <FacilityPanel />
            ) : category.id === "ai" ? (
              // 🔴 **AI の設定は backend の Settings に載せない。** 提供元・接続先・モデルは
              //    Electron main の ai-providers.json、鍵は safeStorage（fw/ai-routing-design.md §4.1）。
              //    `GET /api/settings` が平文で全件返すため、どこへ送る設定もそちらへ置かない。
              <AiPanel />
            ) : category.id === "aiModels" ? (
              <AiModelsPanel />
            ) : category.id === "compute" ? (
              // 接続先は main の compute-endpoints.json、トークンは safeStorage（fw/remote-compute-design.md §4）
              <ComputePanel />
            ) : category.id === "mcp" ? (
              <McpPanel />
            ) : category.id === "usage" ? (
              <UsagePanel />
            ) : category.id === "plugins" ? (
              <PluginManagerPanel />
            ) : category.id === "about" ? (
              <AboutPanel />
            ) : (
              <>
                {/* DB フォルダの切り替えは Electron main が受け持つ（デスクトップのみ） */}
                {category.id === "data" && isDesktop() && <DbFolderPanel />}
                {category.id === "data" && isDesktop() && <GdrivePanel />}
                {category.sections.map((section) => (
                  <section key={section.titleKey} style={{ marginBottom: 22 }}>
                    <h3 style={sectionTitle}>{t(section.titleKey)}</h3>
                    {section.fields.map((field) => (
                      <Field key={field.key} field={field} t={t} value={valueOf(field)} onChange={update} />
                    ))}
                  </section>
                ))}
                {category.id === "viewer" && <WheelDiagnosticsPanel />}
                {category.id === "operator" && (
                  <p data-testid="settings-operator-note" style={{ color: "#8a5a00", fontSize: 13, whiteSpace: "pre-line" }}>
                    {t("operator.note")}
                  </p>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function Field({
  field,
  t,
  value,
  onChange,
}: {
  field: FieldDef;
  t: TFn;
  value: string;
  onChange: (f: FieldDef, value: string) => void;
}) {
  return (
    <div style={fieldRow}>
      <div style={{ flex: 1 }}>
        <div style={{ fontSize: 14 }}>{t(field.labelKey)}</div>
        {field.helpKey && <div style={{ fontSize: 12, color: "#6b7785", marginTop: 2 }}>{t(field.helpKey)}</div>}
      </div>
      <div style={{ flex: "none" }}>{renderControl(field, t, value, onChange)}</div>
    </div>
  );
}

/** セキュリティ状態の確認パネル（Electron が公開する実行時の値を表示。固定値・編集不可）。 */
function SecurityPanel({ t }: { t: TFn }) {
  const sec = (window as unknown as { __GRAPHY_SECURITY__?: { contextIsolation: boolean; sandbox: boolean } })
    .__GRAPHY_SECURITY__;
  if (!sec) {
    return <p style={{ fontSize: 13, color: "#6b7785" }}>{t("settings.security.desktopOnly")}</p>;
  }
  const w = window as unknown as { process?: unknown; require?: unknown };
  const nodeIntegrationOff = typeof w.process === "undefined" && typeof w.require === "undefined";
  const rows: { label: string; ok: boolean }[] = [
    { label: t("settings.security.contextIsolation"), ok: sec.contextIsolation },
    { label: t("settings.security.nodeIntegration"), ok: nodeIntegrationOff },
    { label: t("settings.security.sandbox"), ok: sec.sandbox },
  ];
  return (
    <div>
      <p style={{ fontSize: 13, color: "#6b7785", marginTop: 0 }}>{t("settings.security.note")}</p>
      {rows.map((r) => (
        <div key={r.label} style={fieldRow}>
          <div style={{ flex: 1, fontSize: 14 }}>{r.label}</div>
          <div style={{ color: r.ok ? "#2e7d32" : "#b00020", fontWeight: 600 }}>
            {r.ok ? "✓ " : "✕ "}
            {t(r.ok ? "settings.security.secure" : "settings.security.insecure")}
          </div>
        </div>
      ))}
      <p style={{ fontSize: 12, color: "#8a98a6", marginTop: 12 }}>{t("settings.security.devToolsNote")}</p>
    </div>
  );
}

/** カラー LUT の選択欄。一覧が読めないときも、保存済みの値は選択肢に残す。 */
function LutSelect({ field, t, raw, onChange }: { field: FieldDef; t: TFn; raw: string; onChange: (f: FieldDef, v: string) => void }) {
  const [names, setNames] = useState<string[]>([]);
  useEffect(() => {
    let alive = true;
    fetchLutNames()
      .then((n) => { if (alive) setNames(n); })
      .catch(() => {});
    return () => { alive = false; };
  }, []);
  const options = raw && !names.includes(raw) ? [raw, ...names] : names;
  return (
    <select data-testid={`settings-field-${field.key}`} value={raw} onChange={(e) => onChange(field, e.target.value)} style={input}>
      <option value="">{t("settings.opt.petLut.gray")}</option>
      {options.map((n) => (
        <option key={n} value={n}>{n}</option>
      ))}
    </select>
  );
}

function renderControl(field: FieldDef, t: TFn, raw: string, onChange: (f: FieldDef, v: string) => void) {
  switch (field.type) {
    case "lut":
      return <LutSelect field={field} t={t} raw={raw} onChange={onChange} />;
    case "toggle":
      return (
        <input
          type="checkbox"
          checked={raw === "true"}
          onChange={(e) => onChange(field, String(e.target.checked))}
          style={{ width: 18, height: 18 }}
        />
      );
    case "number":
      return (
        <input
          type="number"
          value={raw}
          min={field.min}
          max={field.max}
          step={field.step}
          onChange={(e) => onChange(field, e.target.value)}
          style={input}
        />
      );
    case "select":
      return (
        <select data-testid={`settings-field-${field.key}`} value={raw} onChange={(e) => onChange(field, e.target.value)} style={input}>
          {field.options?.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label ? o.label(t) : t(o.labelKey)}
            </option>
          ))}
        </select>
      );
    case "color":
      return (
        <input
          type="color"
          value={/^#[0-9a-fA-F]{6}$/.test(raw) ? raw : String(field.default)}
          onChange={(e) => onChange(field, e.target.value)}
          style={{ width: 44, height: 26, padding: 0, border: "1px solid #cdd5de", borderRadius: 4, background: "#fff", cursor: "pointer" }}
        />
      );
    case "text":
    default:
      return <input data-testid={`settings-field-${field.key}`} type="text" maxLength={field.maxLength} value={raw} onChange={(e) => onChange(field, e.target.value)} style={input} />;
  }
}

// --- styles ---
const overlay: React.CSSProperties = {
  position: "fixed",
  inset: 0,
  background: "rgba(0,0,0,0.35)",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  zIndex: 1000,
};
const dialog: React.CSSProperties = {
  width: 740,
  maxWidth: "92vw",
  height: 500,
  maxHeight: "88vh",
  background: "#fff",
  borderRadius: 10,
  boxShadow: "0 12px 40px rgba(0,0,0,0.3)",
  display: "flex",
  flexDirection: "column",
  overflow: "hidden",
  fontFamily: "system-ui, sans-serif",
  color: "#1a1a1a",
};
const header: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  padding: "12px 16px",
  borderBottom: "1px solid #eee",
};
const closeBtn: React.CSSProperties = {
  border: "none",
  background: "transparent",
  fontSize: 16,
  cursor: "pointer",
  color: "#666",
};
const body: React.CSSProperties = { display: "flex", flex: 1, minHeight: 0 };
const sidebar: React.CSSProperties = {
  width: 200,
  flex: "none",
  borderRight: "1px solid #eee",
  padding: 8,
  overflowY: "auto",
  background: "#fafbfc",
};
const navItem: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 6,
  width: "100%",
  textAlign: "left",
  border: "none",
  borderRadius: 6,
  padding: "8px 10px",
  fontSize: 14,
  cursor: "pointer",
};
const panel: React.CSSProperties = { flex: 1, padding: "16px 22px", overflowY: "auto" };
const sectionTitle: React.CSSProperties = {
  fontSize: 12,
  textTransform: "uppercase",
  letterSpacing: 0.5,
  color: "#8a98a6",
  margin: "0 0 6px",
};
const fieldRow: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 16,
  padding: "10px 0",
  borderBottom: "1px solid #f1f3f5",
};
const input: React.CSSProperties = {
  padding: "6px 8px",
  border: "1px solid #cdd5de",
  borderRadius: 6,
  fontSize: 14,
  minWidth: 160,
};
