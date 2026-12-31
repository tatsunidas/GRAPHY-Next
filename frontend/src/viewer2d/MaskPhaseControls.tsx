/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 時相のあるシリーズの塗り ROI の範囲の操作。新しい塗りの範囲の選択（ROI マネージャの上）と、
 * 共有の塗りを時相ごとに分けるボタン（行。確認の窓つき）。
 */
import { useState, useSyncExternalStore } from "react";
import { useI18n } from "../i18n/i18n";
import { getNewPaintPhaseMode, setNewPaintPhaseMode, splitPhaseMask } from "../viewer/maskPhases";
import { subscribePhaseView } from "../viewer/phaseStacks";
import type { MaskPhaseMode } from "../viewer/roiMaskStore";
import { backdropClose } from "../ui/backdropClose";

export function PhaseScopeSelect() {
  const { t } = useI18n();
  const mode = useSyncExternalStore(subscribePhaseView, getNewPaintPhaseMode);
  return (
    <label style={bar}>
      <span>{t("maskPhase.newScope")}</span>
      <select value={mode} onChange={(e) => setNewPaintPhaseMode(e.target.value as MaskPhaseMode)} data-testid="roi-mgr-phase-mode" style={select}>
        <option value="shared">{t("maskPhase.shared")}</option>
        <option value="each">{t("maskPhase.each")}</option>
      </select>
    </label>
  );
}

export function PhaseSplitButton({ maskId, total, onDone }: { maskId: string; total: number; onDone: () => void }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const close = () => setOpen(false);
  const run = async () => {
    setBusy(true);
    try {
      if ((await splitPhaseMask(maskId)) === "tooLarge") window.alert(t("maskPhase.tooLarge"));
    } finally {
      setBusy(false);
      close();
      onDone();
    }
  };
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} style={btn} data-testid="roi-row-phase-split">{t("maskPhase.split")}</button>
      {open && (
        <div style={backdrop} {...backdropClose(close)}>
          <div style={dialog} role="dialog" aria-label={t("maskPhase.split")} data-testid="mask-phase-split-dialog" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => { if (e.key === "Escape") close(); }}>
            <strong>{t("maskPhase.split")}</strong>
            <div>{t("maskPhase.splitBody", { total })}</div>
            <div style={foot}>
              <button type="button" autoFocus onClick={close} style={btn} data-testid="mask-phase-split-cancel">{t("common.cancel")}</button>
              <button type="button" onClick={run} disabled={busy} style={{ ...btn, ...primary }} data-testid="mask-phase-split-apply">{t("maskPhase.splitDo")}</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

const bar: React.CSSProperties = { display: "flex", alignItems: "center", gap: 6, padding: "6px 8px", borderBottom: "1px solid #e6eaee", color: "#33404d" };
const select: React.CSSProperties = { flex: 1, minWidth: 0, fontSize: 12, border: "1px solid #cdd5de", borderRadius: 4 };
const backdrop: React.CSSProperties = { position: "fixed", inset: 0, background: "rgba(0,0,0,0.35)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center" };
const dialog: React.CSSProperties = { width: 340, background: "#fff", color: "#1f2933", borderRadius: 8, boxShadow: "0 8px 32px rgba(0,0,0,0.25)", padding: 14, display: "flex", flexDirection: "column", gap: 10, fontSize: 13 };
const foot: React.CSSProperties = { display: "flex", justifyContent: "flex-end", gap: 8 };
const btn: React.CSSProperties = { border: "1px solid #cdd5de", borderRadius: 5, background: "#fff", color: "#1f2933", cursor: "pointer", fontSize: 12, padding: "2px 8px" };
const primary: React.CSSProperties = { background: "#0b5cad", border: "1px solid #0b5cad", color: "#fff" };
