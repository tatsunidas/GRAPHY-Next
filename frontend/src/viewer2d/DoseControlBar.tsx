/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { useState } from "react";
import { useI18n } from "../i18n/i18n";
import { levelColor, type DoseViewSettings } from "../viewer/doseOverlay";
import type { DoseState } from "../viewer/DoseOverlayViewer";

/** 打っている途中の文字は保ち、確定（Enter・フォーカス移動）で数にする。空は「指定なし」。 */
function NumberBox({ value, placeholder, testid, onCommit }: {
  value: number | null;
  placeholder?: string;
  testid: string;
  onCommit: (v: number | null) => void;
}) {
  const [text, setText] = useState<string | null>(null);
  const commit = () => {
    if (text === null) return;
    const v = Number(text);
    onCommit(text.trim() === "" || !Number.isFinite(v) || v < 0 ? null : v);
    setText(null);
  };
  return (
    <input
      data-testid={testid}
      style={box}
      inputMode="decimal"
      value={text ?? (value === null ? "" : String(value))}
      placeholder={placeholder}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => { if (e.key === "Enter") commit(); }}
    />
  );
}

export function DoseControlBar({ label, state, opacity, view, onOpacityChange, onViewChange, onRemove }: {
  label: string;
  state: DoseState;
  opacity: number;
  view: DoseViewSettings;
  onOpacityChange: (v: number) => void;
  onViewChange: (v: DoseViewSettings) => void;
  onRemove: () => void;
}) {
  const { t } = useI18n();
  const unit = state.status === "ready" && state.unit === "relative" ? t("rtdose.relative") : "Gy";
  const addLevel = (v: number | null) => {
    if (v === null || v <= 0 || v > 200) return;
    onViewChange({ ...view, levels: [...new Set([...view.levels, v])].sort((a, b) => b - a), hidden: view.hidden.filter((h) => h !== v) });
  };
  return (
    <div data-testid="dose-control-bar" style={bar}>
      <strong title={label}>{t("rtdose.title")} {label}</strong>
      <label>
        {t("rtdose.opacity")}
        <input type="range" min={0} max={1} step={0.05} value={opacity} onChange={(e) => onOpacityChange(Number(e.target.value))} />
        {Math.round(opacity * 100)}%
      </label>
      <label>
        {t("rtdose.reference")}
        <NumberBox
          testid="dose-reference"
          value={view.reference}
          placeholder={state.status === "ready" ? state.maxDose.toFixed(1) : ""}
          onCommit={(v) => onViewChange({ ...view, reference: v || null })}
        />
        {unit}{view.reference === null ? t("rtdose.reference.max") : ""}
      </label>
      <label>
        {t("rtdose.cutoff")}
        <NumberBox testid="dose-cutoff" value={view.cutoffPercent} onCommit={(v) => onViewChange({ ...view, cutoffPercent: v ?? 0 })} />%
      </label>
      <span>
        {t("rtdose.isodose")}
        {view.levels.map((l) => {
          const on = !view.hidden.includes(l);
          return (
            <button
              key={l}
              type="button"
              data-testid={`dose-level-${l}`}
              aria-pressed={on}
              style={{ ...button, borderBottom: `3px solid ${levelColor(l)}`, opacity: on ? 1 : 0.45 }}
              onClick={() => onViewChange({ ...view, hidden: on ? [...view.hidden, l] : view.hidden.filter((h) => h !== l) })}
            >{l}%</button>
          );
        })}
        <NumberBox testid="dose-level-add" value={null} placeholder={t("rtdose.addLevel")} onCommit={addLevel} />
      </span>
      <label>
        <input type="checkbox" data-testid="dose-wash-toggle" checked={view.wash} onChange={(e) => onViewChange({ ...view, wash: e.target.checked })} />
        {t("rtdose.wash")}
      </label>
      <button type="button" data-testid="dose-remove" style={{ ...button, marginLeft: "auto" }} title={t("rtdose.remove")} onClick={onRemove}>×</button>
    </div>
  );
}

const bar: React.CSSProperties = { display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, padding: "4px 8px", fontSize: 12, background: "#f3f5f8", color: "#222", borderTop: "1px solid #d5dae0" };
const box: React.CSSProperties = { width: 56, margin: "0 4px", fontSize: 12 };
const button: React.CSSProperties = { marginLeft: 4, padding: "2px 8px", fontSize: 12, background: "#fff", color: "#222", border: "1px solid #c3c9d1", borderRadius: 4, cursor: "pointer" };
