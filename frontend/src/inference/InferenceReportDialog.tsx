/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 推論の数値・分類・文章の表示。サーバー由来の文字は文字としてだけ描く（HTML にしない）。
import { useEffect } from "react";
import { useI18n } from "../i18n/i18n";
import { reportCsv, type CheckedReport } from "./inferenceResults";

export function InferenceReportDialog({ report, pluginName, model, onClose }: {
  report: CheckedReport;
  pluginName: string;
  model: string;
  onClose: () => void;
}) {
  const { t } = useI18n();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const saveCsv = () => {
    const url = URL.createObjectURL(new Blob(["\ufeff", reportCsv(report, model)], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "inference-result.csv";
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div style={backdrop} data-testid="inference-report">
      <div style={panel} role="dialog" aria-modal="true">
        <h2 style={{ fontSize: 14, margin: "0 0 4px" }}>{report.title || t("inference.report.title")}</h2>
        <p style={meta}>
          {t("inference.report.source", { plugin: pluginName })}
          {model ? ` / ${t("inference.report.model", { model })}` : ""}
        </p>
        {report.values.length > 0 ? (
          <table style={table}>
            <thead>
              <tr>
                <th style={cell}>{t("inference.report.name")}</th>
                <th style={cell}>{t("inference.report.value")}</th>
                <th style={cell}>{t("inference.report.unit")}</th>
              </tr>
            </thead>
            <tbody>
              {report.values.map((v, i) => (
                <tr key={i}>
                  <td style={cell}>{v.name}</td>
                  <td style={cell}>{v.value}</td>
                  <td style={cell}>{v.unit}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
        {report.classes.length > 0 ? (
          <table style={table}>
            <thead>
              <tr>
                <th style={cell}>{t("inference.report.class")}</th>
                <th style={cell}>{t("inference.report.probability")}</th>
              </tr>
            </thead>
            <tbody>
              {report.classes.map((c, i) => (
                <tr key={i}>
                  <td style={cell}>{c.name}</td>
                  <td style={cell}>{c.probability ?? t("inference.report.unknown")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
        {report.texts.map((s, i) => (
          <textarea key={i} readOnly value={s} style={text} />
        ))}
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 10 }}>
          <button type="button" onClick={saveCsv}>{t("inference.report.csv")}</button>
          <button type="button" onClick={onClose}>{t("common.close")}</button>
        </div>
      </div>
    </div>
  );
}

const backdrop: React.CSSProperties = {
  position: "fixed", inset: 0, background: "rgba(0,0,0,0.4)", display: "flex",
  alignItems: "center", justifyContent: "center", zIndex: 5000,
};
const panel: React.CSSProperties = {
  background: "#fff", color: "#222", borderRadius: 6, padding: 16, width: 520, maxWidth: "92vw",
  maxHeight: "86vh", overflow: "auto", boxShadow: "0 8px 30px rgba(0,0,0,0.3)",
};
const meta: React.CSSProperties = { fontSize: 11, color: "#6b7785", margin: "0 0 8px" };
const table: React.CSSProperties = { width: "100%", borderCollapse: "collapse", fontSize: 12, marginBottom: 10 };
const cell: React.CSSProperties = { border: "1px solid #dfe6ee", padding: "3px 6px", textAlign: "left" };
const text: React.CSSProperties = { width: "100%", minHeight: 90, fontSize: 12, marginBottom: 8, boxSizing: "border-box" };
