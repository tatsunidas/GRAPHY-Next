/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** DICOM SEG の書き出しの形式を選ぶ窓。選んだ内容は覚えない（開くたびに今の形式・圧縮なし）。 */
import { useState, type CSSProperties } from "react";
import { useI18n } from "../i18n/i18n";
import type { SegOverlap } from "../viewer/segExport";

export interface SegExportChoice {
  format: "BINARY" | "LABELMAP";
  deflate: boolean;
}

export function SegExportDialog({ busy, onSave, onClose }: {
  busy: boolean;
  /** 書き出す。重なりで保存できなかったときは、その内容を返す（窓は開いたままにする）。 */
  onSave: (choice: SegExportChoice) => Promise<SegOverlap | null>;
  onClose: () => void;
}) {
  const { t, locale } = useI18n();
  const [format, setFormat] = useState<SegExportChoice["format"]>("BINARY");
  const [deflate, setDeflate] = useState(false);
  const [overlap, setOverlap] = useState<SegOverlap | null>(null);
  const blocked = overlap !== null && format === "LABELMAP";
  return (
    <div style={backdrop} role="dialog" aria-label={t("roiMgr.segExport.title")} data-testid="seg-export-dialog">
      <div style={panel}>
        <div style={head}>
          <strong>{t("roiMgr.segExport.title")}</strong>
          <button type="button" style={closeButton} onClick={onClose} disabled={busy} title={t("roiMgr.segExport.cancel")}>×</button>
        </div>
        <strong>{t("roiMgr.segExport.format")}</strong>
        {(["BINARY", "LABELMAP"] as const).map((f) => (
          <label key={f} style={item}>
            <input type="radio" name="seg-export-format" checked={format === f} onChange={() => setFormat(f)} data-testid={`seg-export-${f.toLowerCase()}`} />
            <span>{t(f === "BINARY" ? "roiMgr.segExport.binary" : "roiMgr.segExport.labelmap")}</span>
          </label>
        ))}
        <label style={item}>
          <input type="checkbox" checked={deflate} onChange={(e) => setDeflate(e.target.checked)} data-testid="seg-export-deflate" />
          <span>{t("roiMgr.segExport.deflate")}</span>
        </label>
        <div style={note}>{t("roiMgr.segExport.note")}</div>
        {blocked && (
          <div style={warning} role="alert" data-testid="seg-export-overlap">
            {t("roiMgr.segExport.overlap", { first: overlap.first, second: overlap.second, pixels: overlap.pixels.toLocaleString(locale === "ja" ? "ja-JP" : "en-US") })}
          </div>
        )}
        <div style={buttons}>
          <button type="button" style={button} onClick={onClose} disabled={busy} data-testid="seg-export-cancel">{t("roiMgr.segExport.cancel")}</button>
          <button
            type="button" style={blocked || busy ? { ...primary, opacity: 0.5, cursor: "default" } : primary} disabled={blocked || busy} data-testid="seg-export-save"
            onClick={() => void onSave({ format, deflate }).then(setOverlap)}
          >
            {t("roiMgr.segExport.save")}
          </button>
        </div>
      </div>
    </div>
  );
}

const backdrop: CSSProperties = { position: "fixed", inset: 0, background: "rgba(15,23,32,0.35)", zIndex: 5000, display: "flex", alignItems: "center", justifyContent: "center" };
const panel: CSSProperties = { background: "#fff", color: "#1f2933", borderRadius: 8, boxShadow: "0 8px 28px rgba(0,0,0,0.3)", padding: 14, width: 520, maxWidth: "92vw", maxHeight: "80vh", overflow: "auto", display: "flex", flexDirection: "column", gap: 8, fontSize: 13, textAlign: "left" };
const head: CSSProperties = { display: "flex", justifyContent: "space-between", alignItems: "center" };
const item: CSSProperties = { display: "flex", alignItems: "baseline", gap: 8 };
const note: CSSProperties = { color: "#5f6b78", fontSize: 12 };
const warning: CSSProperties = { background: "#fdf0e3", border: "1px solid #e8b06a", color: "#7a4a00", borderRadius: 6, padding: "8px 10px" };
const buttons: CSSProperties = { display: "flex", justifyContent: "flex-end", gap: 8 };
const button: CSSProperties = { border: "1px solid #c3ccd5", background: "#fff", color: "#1f2933", borderRadius: 6, padding: "5px 14px", cursor: "pointer", fontSize: 13 };
const primary: CSSProperties = { ...button, background: "#0b5cad", borderColor: "#0b5cad", color: "#fff" };
const closeButton: CSSProperties = { border: "none", background: "transparent", color: "#5f6b78", fontSize: 18, cursor: "pointer", lineHeight: 1 };
