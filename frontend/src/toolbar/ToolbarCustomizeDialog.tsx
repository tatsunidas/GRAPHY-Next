/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { useI18n } from "../i18n/i18n";
import { backdropClose } from "../ui/backdropClose";
import {
  isShown,
  moveEntry,
  orderedEntries,
  saveToolbarPrefs,
  setEntryShown,
  useToolbarPrefs,
  type ToolbarEntry,
  type ToolbarId,
} from "./toolbarConfig";

/** ツールバーの項目の表示・非表示と順序を変える窓。変更はすぐ反映する。 */
export function ToolbarCustomizeDialog({
  toolbar,
  items,
  groupLabels,
  onClose,
}: {
  toolbar: ToolbarId;
  items: readonly (ToolbarEntry & { label: string })[];
  groupLabels: Record<string, string>;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const prefs = useToolbarPrefs(toolbar);
  const rows = orderedEntries(items, prefs).filter((i) => i.available);
  const groups = [...new Set(rows.map((r) => r.group))];

  return (
    <div style={overlay} data-testid="toolbar-customize-dialog" {...backdropClose(onClose)}>
      <div style={dialog} onClick={(e) => e.stopPropagation()}>
        <div style={header}>
          <strong>{t("toolbarCustom.title")}</strong>
          <button type="button" style={closeBtn} onClick={onClose} aria-label={t("common.close")}>✕</button>
        </div>
        <div style={body}>
          {groups.map((g) => (
            <div key={g}>
              <div style={groupHead}>{groupLabels[g]}</div>
              {rows.filter((r) => r.group === g).map((r) => (
                <div key={r.id} style={row} data-testid="toolbar-custom-row" data-item={r.id}>
                  <label style={{ flex: 1, display: "flex", alignItems: "center", gap: 8 }}>
                    <input
                      type="checkbox"
                      checked={isShown(r, prefs)}
                      disabled={r.fixed}
                      data-testid={`toolbar-custom-show-${r.id}`}
                      onChange={(e) => saveToolbarPrefs(toolbar, setEntryShown(prefs, r.id, e.target.checked))}
                    />
                    {r.label}
                    {r.fixed && <span style={{ color: "#778", fontSize: 12 }}>{t("toolbarCustom.fixed")}</span>}
                  </label>
                  {([-1, 1] as const).map((d) => {
                    const next = moveEntry(items, prefs, r.id, d);
                    return (
                      <button
                        key={d}
                        type="button"
                        style={miniBtn}
                        disabled={!next}
                        data-testid={`toolbar-custom-${d < 0 ? "up" : "down"}-${r.id}`}
                        aria-label={`${t(d < 0 ? "listCol.up" : "listCol.down")}: ${r.label}`}
                        onClick={() => next && saveToolbarPrefs(toolbar, next)}
                      >
                        {d < 0 ? "↑" : "↓"}
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          ))}
        </div>
        <div style={footer}>
          <button type="button" style={btn} data-testid="toolbar-custom-reset" onClick={() => saveToolbarPrefs(toolbar, null)}>
            {t("toolbarCustom.reset")}
          </button>
          <span style={{ flex: 1 }} />
          <button type="button" style={btn} data-testid="toolbar-custom-close" onClick={onClose}>{t("common.close")}</button>
        </div>
      </div>
    </div>
  );
}

const overlay: React.CSSProperties = { position: "fixed", inset: 0, background: "rgba(0,0,0,0.35)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000 };
const dialog: React.CSSProperties = { width: 420, maxWidth: "96vw", maxHeight: "90vh", background: "#fff", borderRadius: 10, boxShadow: "0 12px 40px rgba(0,0,0,0.3)", display: "flex", flexDirection: "column", overflow: "hidden", fontFamily: "system-ui, sans-serif", color: "#1a1a1a" };
const header: React.CSSProperties = { display: "flex", alignItems: "center", justifyContent: "space-between", padding: "12px 16px", borderBottom: "1px solid #eee" };
const closeBtn: React.CSSProperties = { border: "none", background: "transparent", fontSize: 16, cursor: "pointer", color: "#666" };
const body: React.CSSProperties = { padding: "6px 16px", overflow: "auto", flex: 1, minHeight: 0 };
const groupHead: React.CSSProperties = { fontSize: 12, color: "#667", padding: "8px 0 2px", borderBottom: "1px solid #eef1f4" };
const row: React.CSSProperties = { display: "flex", alignItems: "center", gap: 6, padding: "2px 0", fontSize: 13 };
const miniBtn: React.CSSProperties = { border: "1px solid #cdd5de", borderRadius: 5, background: "#fff", cursor: "pointer", fontSize: 12, padding: "1px 7px" };
const footer: React.CSSProperties = { display: "flex", alignItems: "center", gap: 10, padding: "10px 16px", borderTop: "1px solid #eee" };
const btn: React.CSSProperties = { padding: "6px 14px", border: "1px solid #cdd5de", borderRadius: 6, background: "#fff", cursor: "pointer", fontSize: 13, whiteSpace: "nowrap" };
