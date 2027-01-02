/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** DICOM SEG の取り込み: 2 件以上あるときに選ぶ一覧と、取り込めなかった SEG があるときの結果の一覧。RTSTRUCT の結果の一覧も同じ形。 */
import { useState, type CSSProperties } from "react";
import { useI18n } from "../i18n/i18n";
import type { SegCandidate, SegImportOutcome, SegImportReason } from "../viewer/segImport";
import type { RegridInfo } from "../viewer/segRegrid";
import { shiftText } from "../viewer/shiftText";
import { hasRtProblem, type RtStructOutcome } from "../viewer/rtstructImport";

type T = ReturnType<typeof useI18n>["t"];

/** 日付（YYYYMMDD）と時刻（HHMMSS…）を「YYYY-MM-DD HH:mm」にする。読めない値は出さない。 */
export function segDateTime(date: string | null, time: string | null): string {
  const d = /^(\d{4})(\d{2})(\d{2})/.exec(date ?? "");
  if (!d) return "";
  const t = /^(\d{2})(\d{2})/.exec(time ?? "");
  return `${d[1]}-${d[2]}-${d[3]}${t ? ` ${t[1]}:${t[2]}` : ""}`;
}

/** そろえ直した内容の 1 行（大きさ→大きさ、画素間隔、回転・反転）。大きさは 列×行。 */
export function regridText(t: T, r: RegridInfo): string {
  const parts: string[] = [];
  const mm = (v: [number, number]) => `${Number(v[0].toFixed(3))}×${Number(v[1].toFixed(3))}`;
  if (r.from[0] !== r.to[0] || r.from[1] !== r.to[1]) parts.push(`${r.from[0]}×${r.from[1]} → ${r.to[0]}×${r.to[1]}`);
  else if (r.spacing) parts.push(t("roiMgr.regrid.spacing", { from: mm(r.spacing.from), to: mm(r.spacing.to) }));
  if (r.shift) parts.push(t("roiMgr.regrid.shift", { amount: shiftText(t, r.shift) }));
  if (r.turn !== "none") parts.push(t(`roiMgr.regrid.${r.turn}`));
  return parts.join(t("roiMgr.regrid.separator"));
}

export function segReasonText(t: T, r: SegImportReason): string {
  switch (r.kind) {
    case "pixelLength":
      return t(r.actual < r.expected ? "roiMgr.segReason.pixelShort" : "roiMgr.segReason.pixelLength",
        { expected: r.expected.toLocaleString("en-US"), actual: r.actual.toLocaleString("en-US") });
    case "tooLarge":
      return t("roiMgr.segReason.tooLarge", { mb: Math.round(r.bytes / 1048576) });
    case "notInteger":
      return t("roiMgr.segReason.notInteger", { n: r.frames, amount: shiftText(t, { right: r.offset[0], down: r.offset[1] }, 2) });
    case "noRecord":
    case "otherSeries":
    case "positionMismatch":
    case "frameNotShown":
    case "frameUnknown":
    case "oblique":
    case "otherSpace":
    case "shiftOtherSpace":
    case "outside":
    case "vanished":
      return t(`roiMgr.segReason.${r.kind}`, { n: r.frames });
    default:
      return t(`roiMgr.segReason.${r.kind}`);
  }
}

export function SegPickDialog({ candidates, onDone }: { candidates: SegCandidate[]; onDone: (picked: SegCandidate[] | null) => void }) {
  const { t } = useI18n();
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const picked = candidates.filter((c) => !off.has(c.sopInstanceUid));
  const toggle = (id: string) => {
    const next = new Set(off);
    if (!next.delete(id)) next.add(id);
    setOff(next);
  };
  return (
    <div style={backdrop} role="dialog" aria-label={t("roiMgr.segPick.title")} data-testid="seg-pick-dialog">
      <div style={panel}>
        <strong>{t("roiMgr.segPick.title")}</strong>
        <div style={list}>
          {candidates.map((c) => (
            <label key={c.sopInstanceUid} style={item} data-testid="seg-pick-item">
              <input type="checkbox" checked={!off.has(c.sopInstanceUid)} onChange={() => toggle(c.sopInstanceUid)} />
              <span style={name}>{c.name}</span>
              <span style={meta}>{[segDateTime(c.date, c.time), t("roiMgr.segPick.meta", { n: c.segmentCount })].filter(Boolean).join(" ・ ")}</span>
            </label>
          ))}
        </div>
        <div style={meta}>{t("roiMgr.segPick.note")}</div>
        <div style={buttons}>
          <button type="button" style={button} data-testid="seg-pick-cancel" onClick={() => onDone(null)}>{t("roiMgr.segPick.cancel")}</button>
          <button type="button" style={primary} data-testid="seg-pick-ok" disabled={!picked.length} onClick={() => onDone(picked)}>
            {t("roiMgr.segPick.ok", { n: picked.length })}
          </button>
        </div>
      </div>
    </div>
  );
}

export function SegResultDialog({ outcomes, onClose }: { outcomes: SegImportOutcome[]; onClose: () => void }) {
  const { t } = useI18n();
  return (
    <div style={backdrop} role="dialog" aria-label={t("roiMgr.segResult.title")} data-testid="seg-result-dialog">
      <div style={{ ...panel, width: 620 }}>
        <strong>{t("roiMgr.segResult.title")}</strong>
        <div style={list}>
          <table style={table}>
            <thead>
              <tr>
                <th style={{ ...cell, width: "26%" }}>{t("roiMgr.segResult.name")}</th>
                <th style={{ ...cell, width: "18%" }}>{t("roiMgr.segResult.result")}</th>
                <th style={cell}>{t("roiMgr.segResult.reason")}</th>
              </tr>
            </thead>
            <tbody>
              {outcomes.map((o, i) => {
                const state = !o.reasons.length ? "imported" : o.segments > 0 ? "partial" : "notImported";
                return (
                  <tr key={i} data-testid="seg-result-row" data-state={state}>
                    <td style={cell}>{o.name}</td>
                    <td style={{ ...cell, fontWeight: 600, color: STATE_COLOR[state] }}>{t(`roiMgr.segResult.${state}`)}</td>
                    <td style={cell}>
                      {o.segments > 0 && <div>{t("roiMgr.segResult.count", { n: o.segments })}</div>}
                      {o.regrids?.map((r, k) => <div key={`g${k}`}>{t("roiMgr.regrid.row", { detail: regridText(t, r) })}</div>)}
                      {o.reasons.map((r, k) => <div key={k}>{segReasonText(t, r)}</div>)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div style={buttons}>
          <button type="button" style={primary} data-testid="seg-result-close" onClick={onClose}>{t("roiMgr.segResult.close")}</button>
        </div>
      </div>
    </div>
  );
}

export function RtStructResultDialog({ outcomes, onClose }: { outcomes: RtStructOutcome[]; onClose: () => void }) {
  const { t } = useI18n();
  return (
    <div style={backdrop} role="dialog" aria-label={t("roiMgr.rtResult.title")} data-testid="rt-result-dialog">
      <div style={{ ...panel, width: 620 }}>
        <strong>{t("roiMgr.rtResult.title")}</strong>
        <div style={list}>
          <table style={table}>
            <thead>
              <tr>
                <th style={{ ...cell, width: "26%" }}>{t("roiMgr.rtResult.name")}</th>
                <th style={{ ...cell, width: "18%" }}>{t("roiMgr.segResult.result")}</th>
                <th style={cell}>{t("roiMgr.segResult.reason")}</th>
              </tr>
            </thead>
            <tbody>
              {outcomes.map((o, i) => {
                const made = o.masks + o.shapes > 0;
                const state = !made ? "notImported" : hasRtProblem(o) ? "partial" : "imported";
                const types = Object.entries(o.skippedByType);
                return (
                  <tr key={i} data-testid="rt-result-row" data-state={state}>
                    <td style={cell}>{o.name}</td>
                    <td style={{ ...cell, fontWeight: 600, color: STATE_COLOR[state] }}>{t(`roiMgr.segResult.${state}`)}</td>
                    <td style={cell}>
                      {o.masks > 0 && <div>{t("roiMgr.segResult.count", { n: o.masks })}</div>}
                      {o.shapes > 0 && <div>{t("roiMgr.rtResult.shapes", { n: o.shapes })}</div>}
                      {Object.entries(o.rejected).map(([why, n]) => n > 0 && <div key={why}>{t(`roiMgr.rtReason.${why}`, { n })}</div>)}
                      {types.length > 0 && (
                        <div>{t("roiMgr.rtReason.type", { n: types.reduce((a, [, n]) => a + n, 0), types: types.map(([type, n]) => `${type} ${n}`).join(", ") })}</div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div style={buttons}>
          <button type="button" style={primary} data-testid="rt-result-close" onClick={onClose}>{t("roiMgr.segResult.close")}</button>
        </div>
      </div>
    </div>
  );
}

const STATE_COLOR = { imported: "#1c6b3a", partial: "#8a5a00", notImported: "#9b1c1c" } as const;
const backdrop: CSSProperties = { position: "fixed", inset: 0, background: "rgba(15,23,32,0.35)", zIndex: 5000, display: "flex", alignItems: "center", justifyContent: "center" };
const panel: CSSProperties = { background: "#fff", color: "#1f2933", borderRadius: 8, boxShadow: "0 8px 28px rgba(0,0,0,0.3)", padding: 14, width: 460, maxWidth: "92vw", maxHeight: "80vh", display: "flex", flexDirection: "column", gap: 10, fontSize: 13 };
const list: CSSProperties = { overflow: "auto", minHeight: 0 };
const item: CSSProperties = { display: "flex", alignItems: "baseline", gap: 8, padding: "3px 0", flexWrap: "wrap" };
const name: CSSProperties = { overflowWrap: "anywhere" };
const meta: CSSProperties = { color: "#5f6b78", fontSize: 12 };
const buttons: CSSProperties = { display: "flex", justifyContent: "flex-end", gap: 8 };
const button: CSSProperties = { padding: "5px 12px", border: "1px solid #b8c2cc", borderRadius: 5, background: "#fff", color: "#1f2933", cursor: "pointer" };
const primary: CSSProperties = { ...button, background: "#0b5cad", borderColor: "#0b5cad", color: "#fff" };
const table: CSSProperties = { borderCollapse: "collapse", width: "100%" };
const cell: CSSProperties = { border: "1px solid #dde4ea", padding: "5px 8px", textAlign: "left", verticalAlign: "top", overflowWrap: "anywhere" };
