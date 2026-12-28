/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** RT Plan の内容を表にする（表示だけ）。ビームの行を開くと制御点が出る。 */
import { Fragment, useEffect, useState } from "react";
import { useI18n } from "../i18n/i18n";
import { cumulativeMeterset, fetchRtPlans, jawField, totalMeterset, type RtBeam, type RtPlan } from "./rtPlanView";

export function RtPlanPanel({ studyUid, seriesUid }: { studyUid: string; seriesUid: string }) {
  const { t } = useI18n();
  const [plans, setPlans] = useState<RtPlan[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    setPlans(null);
    setFailed(false);
    fetchRtPlans(studyUid, seriesUid)
      .then((p) => { if (alive) setPlans(p); })
      .catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, [studyUid, seriesUid]);

  return (
    <div data-testid="rtplan-panel" style={{ overflow: "auto", flex: 1, minHeight: 0, fontSize: 13, color: "#222" }}>
      {failed && <p style={{ color: "#b00020" }}>{t("rtplan.failed")}</p>}
      {!failed && !plans && <p>{t("common.loading")}</p>}
      {plans?.length === 0 && <p>{t("rtplan.none")}</p>}
      {plans?.map((plan) => <PlanTable key={plan.sopInstanceUid} plan={plan} />)}
    </div>
  );
}

function PlanTable({ plan }: { plan: RtPlan }) {
  const { t } = useI18n();
  const [open, setOpen] = useState<number | null>(null);
  const absent = t("rtplan.absent");
  const show = (v: number | string | null | undefined, digits?: number) =>
    v === null || v === undefined || v === "" ? absent : typeof v === "number" && digits !== undefined ? v.toFixed(digits) : String(v);
  const angle = (v: number | null) => (v === null ? absent : `${v}°`);
  const fractions = plan.fractionGroups.length === 1 ? show(plan.fractionGroups[0].fractions)
    : plan.fractionGroups.length ? plan.fractionGroups.map((g) => show(g.fractions)).join(" / ") : absent;
  const total = totalMeterset(plan.beams);
  const field = (b: RtBeam) => {
    const f = jawField(b);
    return f ? `${f[0].toFixed(1)} × ${f[1].toFixed(1)} mm` : absent;
  };
  return (
    <section style={{ marginBottom: 12 }}>
      <h3 style={{ fontSize: 14, margin: "8px 0 4px" }}>RT Plan — {plan.label || absent}</h3>
      <div data-testid="rtplan-summary">
        {t("rtplan.summary", {
          fractions,
          dose: plan.targetPrescriptionDoses.length ? plan.targetPrescriptionDoses.map((d) => `${d} Gy`).join(", ") : absent,
          beams: plan.beams.length,
          mu: total === null ? absent : total.toFixed(1),
        })}
      </div>
      <table style={table}>
        <thead>
          <tr style={{ background: "#f3f5f8" }}>
            {["number", "name", "type", "radiation", "energy", "gantry", "collimator", "couch", "mu", "controlPoints", "field"].map((k) => (
              <th key={k} style={cell}>{t(`rtplan.col.${k}`)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {plan.beams.map((b, i) => {
            const first = b.controlPoints[0];
            const devices = [...new Set(b.controlPoints.flatMap((c) => Object.keys(c.positions ?? {})))];
            return (
              <Fragment key={i}>
                <tr data-testid="rtplan-beam" style={{ borderTop: "1px solid #e5e8ec" }}>
                  <td style={cell}>
                    <button type="button" data-testid={`rtplan-open-${i}`} aria-expanded={open === i} style={toggle} onClick={() => setOpen(open === i ? null : i)}>
                      {open === i ? "▾" : "▸"} {show(b.number)}
                    </button>
                  </td>
                  <td style={cell}>{show(b.name)}</td>
                  <td style={cell}>{show(b.type)}</td>
                  <td style={cell}>{show(b.radiationType)}</td>
                  <td style={cell}>{show(first?.energy)}</td>
                  <td style={cell}>{angle(first?.gantryAngle ?? null)}</td>
                  <td style={cell}>{angle(first?.collimatorAngle ?? null)}</td>
                  <td style={cell}>{angle(first?.couchAngle ?? null)}</td>
                  <td style={cell}>{show(b.meterset, 1)}{b.meterset !== null && b.dosimeterUnit && b.dosimeterUnit !== "MU" ? ` ${b.dosimeterUnit}` : ""}</td>
                  <td style={cell}>{b.controlPoints.length}</td>
                  <td style={cell}>{field(b)}</td>
                </tr>
                {open === i && (
                  <tr>
                    <td colSpan={11} style={{ padding: "4px 8px 8px 28px" }}>
                      <table data-testid="rtplan-control-points" style={table}>
                        <thead>
                          <tr>
                            <th style={cell}>{t("rtplan.col.number")}</th>
                            <th style={cell}>{t("rtplan.col.gantry")}</th>
                            <th style={cell}>{t("rtplan.col.cumulativeMu")}</th>
                            {devices.map((d) => <th key={d} style={cell}>{d} [mm]</th>)}
                          </tr>
                        </thead>
                        <tbody>
                          {b.controlPoints.map((c, k) => (
                            <tr key={k}>
                              <td style={cell}>{show(c.index)}</td>
                              <td style={cell}>{angle(c.gantryAngle)}{c.gantryRotation && c.gantryRotation !== "NONE" ? ` ${c.gantryRotation}` : ""}</td>
                              <td style={cell}>{show(cumulativeMeterset(b, c), 1)}</td>
                              {devices.map((d) => (
                                <td key={d} style={cell}>
                                  <div style={{ maxWidth: 420, maxHeight: 60, overflow: "auto" }}>{c.positions?.[d]?.join(", ") ?? absent}</div>
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

const table: React.CSSProperties = { borderCollapse: "collapse", width: "100%", marginTop: 6 };
const cell: React.CSSProperties = { textAlign: "left", padding: "3px 8px", verticalAlign: "top" };
const toggle: React.CSSProperties = { border: "none", background: "none", cursor: "pointer", padding: 0, fontSize: 13, color: "#0b5cad" };
