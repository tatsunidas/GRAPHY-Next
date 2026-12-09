/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * ROI を別シリーズへ（患者座標で）写すときの、宛先タイルの選択ダイアログ。
 * 既定は先頭の候補（選び直さなくても「写す」で通る）。候補が無いときは、このダイアログを出さずに理由を伝える（呼び出し側）。
 */
import { useState } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../i18n/i18n";
import { viewerOverlayProps } from "../viewer/viewerOverlay";

export interface RoiTransferCandidate {
  id: string;
  /** 「3: AXIAL CT」のような見出し。 */
  label: string;
  modality?: string;
}

export function RoiTransferDialog({
  roiName,
  candidates,
  onConfirm,
  onClose,
}: {
  roiName: string;
  candidates: RoiTransferCandidate[];
  onConfirm: (tileId: string) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [sel, setSel] = useState<string>(candidates[0]?.id ?? "");
  return createPortal(
    <div style={backdrop}>
      <div style={panel} data-testid="roi-transfer-dialog" {...viewerOverlayProps}>
        <div style={title}>{t("roi.transfer.title")}</div>
        <div style={body}>
          <p style={lead}>{t("roi.transfer.lead", { name: roiName })}</p>
          <div role="radiogroup" style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            {candidates.map((c) => (
              <label key={c.id} style={row}>
                <input type="radio" name="roi-transfer-dest" checked={sel === c.id} onChange={() => setSel(c.id)} data-testid={`roi-transfer-tile-${c.id}`} />
                <span>{c.label}</span>
                {c.modality && <span style={mod}>{c.modality}</span>}
              </label>
            ))}
          </div>
          <p style={note}>{t("roi.transfer.note")}</p>
        </div>
        <div style={buttons}>
          <button style={btn} data-testid="roi-transfer-cancel" onClick={onClose}>{t("common.cancel")}</button>
          <button style={{ ...btn, ...primary }} data-testid="roi-transfer-confirm" disabled={!sel} onClick={() => onConfirm(sel)}>
            {t("roi.transfer.confirm")}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

const backdrop: React.CSSProperties = { position: "fixed", inset: 0, background: "rgba(0,0,0,0.45)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 10000 };
const panel: React.CSSProperties = { width: 440, maxWidth: "92vw", maxHeight: "90vh", display: "flex", flexDirection: "column", background: "#fff", borderRadius: 6, boxShadow: "0 8px 32px rgba(0,0,0,0.35)", overflow: "hidden", fontFamily: "system-ui, sans-serif" };
const title: React.CSSProperties = { padding: "10px 16px", background: "#0b5cad", color: "#fff", fontSize: 13, fontWeight: 600 };
const body: React.CSSProperties = { padding: "14px 16px", fontSize: 12, color: "#22303d", overflowY: "auto" };
const lead: React.CSSProperties = { margin: "0 0 8px" };
const row: React.CSSProperties = { display: "flex", alignItems: "center", gap: 8, padding: "3px 0", cursor: "pointer" };
const mod: React.CSSProperties = { marginLeft: "auto", fontSize: 11, color: "#5a6b7b" };
const note: React.CSSProperties = { margin: "10px 0 0", color: "#8a4b00", fontSize: 11 };
const buttons: React.CSSProperties = { display: "flex", justifyContent: "flex-end", gap: 8, padding: "10px 16px", borderTop: "1px solid #dfe6ee" };
const btn: React.CSSProperties = { padding: "5px 14px", fontSize: 12, border: "1px solid #b9c6d4", borderRadius: 4, background: "#fff", cursor: "pointer" };
const primary: React.CSSProperties = { background: "#0b5cad", border: "1px solid #0b5cad", color: "#fff" };
