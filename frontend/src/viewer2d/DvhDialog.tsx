/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 構造ごとの DVH（累積）と指標。構造は ROI マネージャの ROI、線量は同じ検査の RT Dose。 */
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { metaData } from "@cornerstonejs/core";
import { fetchSeries } from "../api";
import { useI18n } from "../i18n/i18n";
import { doseUnreadableReason, loadDose, type DoseVolume } from "../viewer/doseLoader";
import { computeDvh, cumulativeCurve, doseAtVolumePercent, voxelsAtLeast, type DvhResult } from "../viewer/dvh/dvhCore";
import { collectRtStructRois, type RtStructMaskRef } from "../viewer/rtstructExport";

interface Structure { name: string; color: string; result: DvhResult }
interface Metric { kind: "D" | "V"; value: number }
type State =
  | { status: "loading" }
  | { status: "message"; key: string }
  | { status: "ready"; otherFrame: number; dose: DoseVolume; structures: Structure[] };

const PALETTE = ["#e00000", "#0096c8", "#2e8b57", "#b8860b", "#8a2be2", "#d2691e"];
const CLOSED = ["CLOSED_PLANAR", "CLOSEDPLANAR_XOR"];

export function DvhDialog({ shapeUids, masks, onClose }: { shapeUids: string[]; masks: RtStructMaskRef[]; onClose: () => void }) {
  const { t } = useI18n();
  // 開いた時点の ROI で計算する（開いている間の再描画で配列が作り直されても計算し直さない）。
  const [input] = useState(() => collectRtStructRois(shapeUids, masks));
  const [doses, setDoses] = useState<{ uid: string; label: string }[]>([]);
  const [doseUid, setDoseUid] = useState("");
  const [state, setState] = useState<State>({ status: "loading" });
  const [metrics, setMetrics] = useState<Metric[]>([{ kind: "D", value: 95 }]);
  const [kind, setKind] = useState<Metric["kind"]>("D");
  const [value, setValue] = useState("");

  const areas = input.rois.filter((r) => r.contours.some((c) => CLOSED.includes(c.geometricType ?? "CLOSED_PLANAR")));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    let alive = true;
    if (!areas.length || !input.studyUid) {
      setState({ status: "message", key: "rtdose.dvh.noStructure" });
      return;
    }
    fetchSeries(input.studyUid)
      .then((series) => {
        if (!alive) return;
        const found = series.filter((s) => s.modality === "RTDOSE")
          .map((s) => ({ uid: s.seriesInstanceUid, label: s.seriesDescription || `#${s.seriesNumber ?? "?"}` }));
        if (!found.length) {
          setState({ status: "message", key: "rtdose.dvh.noDose" });
          return;
        }
        setDoses(found);
        setDoseUid(found[0].uid);
      })
      .catch(() => { if (alive) setState({ status: "message", key: "rtdose.dvh.failed" }); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [input]);

  useEffect(() => {
    let alive = true;
    if (!doseUid || !input.studyUid) return;
    setState({ status: "loading" });
    loadDose(input.studyUid, doseUid)
      .then(async (dose) => {
        if (!alive) return;
        const inFrame = areas.filter((r) => r.forUid === dose.frameOfReferenceUid);
        if (!inFrame.length) {
          setState({ status: "message", key: "rtdose.frameOfReferenceMismatch" });
          return;
        }
        // 「計算しています」を描かせてから重い計算に入る。
        await new Promise((r) => setTimeout(r, 30));
        if (!alive) return;
        const thickness = input.refImageId
          ? (metaData.get("imagePlaneModule", input.refImageId) as { sliceThickness?: number } | undefined)?.sliceThickness
          : undefined;
        const structures = inFrame.map((r, i) => ({
          name: r.name,
          color: r.color ? `rgb(${r.color.join(",")})` : PALETTE[i % PALETTE.length],
          result: computeDvh(dose.volume, r.contours, thickness),
        }));
        setState({ status: "ready", dose, structures, otherFrame: areas.length - inFrame.length });
      })
      .catch((e) => { if (alive) setState({ status: "message", key: doseUnreadableReason(e) ?? "rtdose.dvh.failed" }); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [input, doseUid]);

  const unit = state.status === "ready" && state.dose.unit === "relative" ? t("rtdose.relative") : "Gy";
  const num = (v: number | null) => (v === null ? "—" : v.toFixed(1));
  const metricLabel = (m: Metric) => (m.kind === "D" ? `D${m.value}% [${unit}]` : `V${m.value}${unit === "Gy" ? "Gy" : ""} [%]`);
  const metricValue = (r: DvhResult, m: Metric) =>
    m.kind === "D" ? num(doseAtVolumePercent(r, m.value)) : num(r.voxels ? (voxelsAtLeast(r, m.value) * 100) / r.voxels : null);
  const add = () => {
    const v = Number(value);
    if (value.trim() === "" || !Number.isFinite(v) || v < 0 || (kind === "D" && v > 100)) return;
    if (!metrics.some((m) => m.kind === kind && m.value === v)) setMetrics([...metrics, { kind, value: v }]);
    setValue("");
  };

  return createPortal(
    <div style={backdrop}>
      <div role="dialog" aria-label="DVH" data-testid="dvh-dialog" style={panel}>
        <div style={header}>
          <strong>{t("rtdose.dvh.title")}</strong>
          {doses.length > 0 && (
            <label>
              {t("rtdose.dvh.dose")}{" "}
              <select data-testid="dvh-dose" value={doseUid} onChange={(e) => setDoseUid(e.target.value)}>
                {doses.map((d) => <option key={d.uid} value={d.uid}>{d.label}</option>)}
              </select>
            </label>
          )}
          {state.status === "ready" && <span>{t("rtdose.dvh.unit", { unit })}</span>}
          <button type="button" data-testid="dvh-close" style={{ marginLeft: "auto" }} onClick={onClose}>×</button>
        </div>
        {state.status === "loading" && <p data-testid="dvh-loading">{t("rtdose.dvh.loading")}</p>}
        {state.status === "message" && <p data-testid="dvh-message" data-reason={state.key}>{t(state.key)}</p>}
        {state.status === "ready" && (
          <>
            <Curves structures={state.structures} top={state.dose.maxDose} xLabel={t("rtdose.dvh.axisDose", { unit })} yLabel={t("rtdose.dvh.axisVolume")} />
            <table data-testid="dvh-table" style={table}>
              <thead>
                <tr>
                  <th style={{ textAlign: "left" }}>{t("rtdose.dvh.structure")}</th>
                  <th>{t("rtdose.dvh.volume")}</th>
                  <th>{t("rtdose.dvh.min")}</th>
                  <th>{t("rtdose.dvh.mean")}</th>
                  <th>{t("rtdose.dvh.max")}</th>
                  {metrics.map((m) => <th key={m.kind + m.value}>{metricLabel(m)}</th>)}
                </tr>
              </thead>
              <tbody>
                {state.structures.map((s, i) => (
                  <tr key={i} data-testid="dvh-row">
                    <td style={{ textAlign: "left" }}>
                      <span style={{ display: "inline-block", width: 10, height: 10, background: s.color, marginRight: 6 }} />
                      {s.name}
                      {s.result.partlyOutsideDose && <em style={warn}>{t("rtdose.dvh.outside")}</em>}
                    </td>
                    {s.result.voxels === 0 ? (
                      <td colSpan={4 + metrics.length} style={{ textAlign: "left" }}>{t("rtdose.dvh.noVoxel")}</td>
                    ) : (
                      <>
                        <td>{(s.result.volumeMm3 / 1000).toFixed(1)}</td>
                        <td>{num(s.result.min)}</td>
                        <td>{num(s.result.mean)}</td>
                        <td>{num(s.result.max)}</td>
                        {metrics.map((m) => <td key={m.kind + m.value}>{metricValue(s.result, m)}</td>)}
                      </>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
            {state.otherFrame > 0 && <div data-testid="dvh-other-frame" style={{ marginTop: 4 }}><em style={warn}>{t("rtdose.dvh.otherFrame", { n: state.otherFrame })}</em></div>}
            <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 8 }}>
              <select data-testid="dvh-metric-kind" value={kind} onChange={(e) => setKind(e.target.value as Metric["kind"])}>
                <option value="D">{t("rtdose.dvh.metricD")}</option>
                <option value="V">{t("rtdose.dvh.metricV", { unit })}</option>
              </select>
              <input data-testid="dvh-metric-value" inputMode="decimal" style={{ width: 70 }} value={value}
                onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") add(); }} />
              <button type="button" data-testid="dvh-metric-add" onClick={add}>{t("rtdose.dvh.addMetric")}</button>
            </div>
            <p style={{ fontSize: 11, color: "#666" }}>{t("rtdose.dvh.note")}</p>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}

function Curves({ structures, top, xLabel, yLabel }: { structures: Structure[]; top: number; xLabel: string; yLabel: string }) {
  const W = 680, H = 260, L = 46, B = 36, T = 14;
  const x = (d: number) => L + (top > 0 ? (d / top) * W : 0);
  const y = (v: number) => T + H - (v / 100) * H;
  return (
    <svg data-testid="dvh-chart" viewBox={`0 0 ${L + W + 16} ${T + H + B}`} style={{ width: "100%", fontSize: 11 }}>
      {[0, 25, 50, 75, 100].map((v) => (
        <g key={v}>
          <line x1={L} x2={L + W} y1={y(v)} y2={y(v)} stroke="#e1e5ea" />
          <text x={L - 6} y={y(v) + 4} textAnchor="end" fill="#555">{v}</text>
        </g>
      ))}
      {[0, 0.25, 0.5, 0.75, 1].map((f) => (
        <text key={f} x={x(top * f)} y={T + H + 14} textAnchor="middle" fill="#555">{(top * f).toFixed(1)}</text>
      ))}
      <text x={L + W / 2} y={T + H + 30} textAnchor="middle" fill="#333">{xLabel}</text>
      <text x={12} y={T + H / 2} textAnchor="middle" fill="#333" transform={`rotate(-90 12 ${T + H / 2})`}>{yLabel}</text>
      {structures.map((s, i) => (
        <polyline key={i} data-testid="dvh-curve" fill="none" stroke={s.color} strokeWidth={2}
          points={cumulativeCurve(s.result, top, 200).map(([d, v]) => `${x(d).toFixed(1)},${y(v).toFixed(1)}`).join(" ")} />
      ))}
    </svg>
  );
}

const backdrop: React.CSSProperties = { position: "fixed", inset: 0, zIndex: 3000, display: "flex", alignItems: "center", justifyContent: "center", background: "rgba(0,0,0,0.35)" };
const panel: React.CSSProperties = { width: 780, maxWidth: "95vw", maxHeight: "92vh", overflow: "auto", background: "#fff", color: "#222", borderRadius: 8, padding: 16, fontSize: 13 };
const header: React.CSSProperties = { display: "flex", alignItems: "center", gap: 14, marginBottom: 8 };
const table: React.CSSProperties = { width: "100%", borderCollapse: "collapse", textAlign: "right" };
const warn: React.CSSProperties = { marginLeft: 8, color: "#b45309", fontStyle: "normal", fontSize: 11 };
