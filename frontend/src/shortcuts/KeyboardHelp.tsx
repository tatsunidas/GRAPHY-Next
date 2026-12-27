/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { SHORTCUTS, displayShortcut, type ShortcutGroup } from "./registry";
import { useI18n } from "../i18n/i18n";
import { useWlPresets } from "../viewer2d/wlPresetStore";
import { WL_FKEYS, isSetPreset, presetListLabel } from "../viewer2d/wlPresets";
import { isDesktop } from "../desktopBridge";

export function KeyboardHelp({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useI18n();
  const presets = useWlPresets();
  if (!open) return null;

  // W/L プリセットのキーは利用者が変えられるので、保存内容から出す。
  const presetKeys = WL_FKEYS.flatMap((fkey) => presets.filter((p) => p.fkey === fkey));

  const groups: { group: ShortcutGroup; titleKey: string }[] = [
    { group: "global", titleKey: "sc.group.global" },
    { group: "tools", titleKey: "sc.group.tools" },
    { group: "navigation", titleKey: "sc.group.navigation" },
    { group: "display", titleKey: "sc.group.display" },
    { group: "system", titleKey: "sc.group.system" },
  ];

  return (
    <div style={overlay} onClick={onClose}>
      <div style={dialog} onClick={(e) => e.stopPropagation()}>
        <div style={header}>
          <span style={{ fontWeight: 700 }}>{t("sc.title")}</span>
          <button style={closeBtn} onClick={onClose} aria-label={t("common.close")}>
            ✕
          </button>
        </div>
        <div style={{ padding: "12px 18px", overflow: "auto" }}>
          {groups.map((g) => {
            const items = SHORTCUTS.filter((s) => s.group === g.group);
            return (
              <section key={g.group} style={{ marginBottom: 18 }}>
                <h3 style={sectionTitle}>{t(g.titleKey)}</h3>
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                  <tbody>
                    {items.map((s) => (
                      <tr key={s.id} style={{ borderBottom: "1px solid #f1f3f5" }}>
                        <td style={{ padding: "6px 10px", width: 160 }}>
                          <kbd style={kbd}>{displayShortcut(s)}</kbd>
                        </td>
                        <td style={{ padding: "6px 10px", color: s.planned ? "#9aa7b3" : "#222" }}>
                          {t(s.descriptionKey)}
                          {s.planned && <span style={{ marginLeft: 6, fontSize: 11 }}>{t("sc.planned")}</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
            );
          })}
          {presetKeys.length > 0 && (
            <section style={{ marginBottom: 18 }} data-testid="sc-wl-presets">
              <h3 style={sectionTitle}>{t("sc.group.wlPreset")}</h3>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                <tbody>
                  {presetKeys.map((p) => (
                    <tr key={p.key} style={{ borderBottom: "1px solid #f1f3f5" }} data-testid={`sc-wl-${p.fkey}`} data-set={isSetPreset(p)}>
                      <td style={{ padding: "6px 10px", width: 160 }}>
                        <kbd style={kbd}>{p.fkey}</kbd>
                      </td>
                      <td style={{ padding: "6px 10px", color: "#222" }}>
                        {t("sc.wlPreset", { name: presetListLabel(p, t), modality: p.modality || t("wlPreset.modality.all") })}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p style={{ fontSize: 12, color: "#5a6672", margin: "6px 10px 0" }}>
                {t("sc.wlPresetNote")}
                {!isDesktop() && <> {t("sc.wlPresetBrowserNote")}</>}
              </p>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}

const overlay: React.CSSProperties = {
  position: "fixed",
  inset: 0,
  background: "rgba(0,0,0,0.35)",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  zIndex: 1001,
};
const dialog: React.CSSProperties = {
  width: 520,
  maxWidth: "92vw",
  maxHeight: "84vh",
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
const closeBtn: React.CSSProperties = { border: "none", background: "transparent", fontSize: 16, cursor: "pointer", color: "#666" };
const sectionTitle: React.CSSProperties = {
  fontSize: 12,
  textTransform: "uppercase",
  letterSpacing: 0.5,
  color: "#8a98a6",
  margin: "0 0 6px",
};
const kbd: React.CSSProperties = {
  display: "inline-block",
  padding: "2px 8px",
  border: "1px solid #cdd5de",
  borderRadius: 5,
  background: "#f6f8fa",
  fontFamily: "ui-monospace, monospace",
  fontSize: 12,
};
