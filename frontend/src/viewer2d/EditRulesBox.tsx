/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** ROI マネージャの一覧の下の「編集の規則」。画面を開いている間だけの設定。 */
import { DEFAULT_RULES, isDefaultRules, setEditRules, useEditRules, type EditRules } from "../viewer/editRules";
import { useI18n } from "../i18n/i18n";

const row: React.CSSProperties = { display: "flex", alignItems: "center", gap: 6, padding: "2px 0", flexWrap: "wrap" };
const num = (v: string): number | null => (v.trim() === "" || !Number.isFinite(Number(v)) ? null : Number(v));

export default function EditRulesBox({ selectedCount }: { selectedCount: number }) {
  const { t } = useI18n();
  const r = useEditRules();
  const select = <K extends "overwrite" | "area" | "eraser">(key: K, values: EditRules[K][]) => (
    <label style={row}>
      <span style={{ minWidth: 92 }}>{t(`roiRules.${key}`)}</span>
      <select value={r[key]} onChange={(e) => setEditRules({ [key]: e.target.value })} data-testid={`rules-${key}`}>
        {values.map((v) => (
          <option key={v} value={v}>{t(`roiRules.${key}.${v}`)}</option>
        ))}
      </select>
    </label>
  );
  return (
    <details style={{ borderTop: "1px solid #dde3ea", padding: "6px 0", fontSize: 12 }} data-testid="edit-rules">
      <summary style={{ cursor: "pointer", fontWeight: 600 }}>
        {t("roiRules.title")}
        {!isDefaultRules(r) && <span style={{ marginLeft: 6, background: "#fff3cd", color: "#6b4e00", borderRadius: 4, padding: "0 6px", fontWeight: 400 }} data-testid="rules-active">{t("roiRules.active")}</span>}
      </summary>
      {select("overwrite", ["none", "visible", "all"])}
      {select("area", ["any", "selected"])}
      {r.area === "selected" && (
        <div style={{ color: selectedCount ? "#6b7682" : "#b3261e" }} data-testid="rules-area-note">
          {selectedCount ? t("roiRules.areaCount", { n: selectedCount }) : t("roiRules.areaNone")}
        </div>
      )}
      <div style={row}>
        <label>
          <input type="checkbox" checked={r.useRange} onChange={(e) => setEditRules({ useRange: e.target.checked })} data-testid="rules-range" /> {t("roiRules.range")}
        </label>
        {r.useRange && (["lower", "upper"] as const).map((k) => (
          <label key={k}>
            {t(`roiRules.${k}`)}{" "}
            <input type="number" style={{ width: 70 }} defaultValue={r[k] ?? ""} onChange={(e) => setEditRules({ [k]: num(e.target.value) })} data-testid={`rules-${k}`} />
          </label>
        ))}
      </div>
      {select("eraser", ["selected", "all"])}
      {!isDefaultRules(r) && (
        <button type="button" onClick={() => setEditRules(DEFAULT_RULES)} data-testid="rules-reset">{t("roiRules.reset")}</button>
      )}
    </details>
  );
}
