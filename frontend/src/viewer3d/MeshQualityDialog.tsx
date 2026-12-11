/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 面の品質（間引き・平滑化）。「計算」で前後の数値を見てから「面を追加」する。元の面は変えない。 */
import { useEffect, useRef, useState } from "react";
import { useI18n } from "../i18n/i18n";
import {
  DEFAULT_KEEP_PERCENT, MESH_SMOOTHINGS, stlBytes,
  type MeshQualityOptions, type MeshQualityResult, type MeshSmoothing, type MeshStats,
} from "../viewer/meshQuality";
import { abortMeshQuality, addQualityMesh, computeMeshQuality, type MeshQualityDeps } from "./meshQualityCommands";

export function MeshQualityDialog({ objectId, deps, onClose }: { objectId: string; deps: MeshQualityDeps; onClose: () => void }) {
  const { t } = useI18n();
  const obj = deps.listObjects().find((o) => o.id === objectId);
  const [keep, setKeep] = useState(String(DEFAULT_KEEP_PERCENT));
  const [smoothing, setSmoothing] = useState<MeshSmoothing>("none");
  const [done, setDone] = useState<{ result: MeshQualityResult; opts: MeshQualityOptions } | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [message, setMessage] = useState("");
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      abortMeshQuality();
    };
  }, []);

  const keepPercent = Number(keep);
  const valid = Number.isInteger(keepPercent) && keepPercent >= 1 && keepPercent <= 100;
  const computing = progress !== null;
  // 指定を変えたら、前の指定の結果は使わない。
  const changed = () => {
    setDone(null);
    setMessage("");
  };

  const compute = async () => {
    const opts = { keepPercent, smoothing };
    changed();
    setProgress(0);
    const out = await computeMeshQuality(deps, objectId, opts, (p) => alive.current && setProgress(p));
    if (!alive.current) return;
    setProgress(null);
    if (out.ok) setDone({ result: out.result, opts });
    else if (out.error !== "aborted") setMessage(t(`meshQuality.error.${out.error}`));
  };

  const add = () => {
    if (!done) return;
    const id = addQualityMesh(deps, objectId, done.result, done.opts);
    setMessage(t(id ? "meshQuality.added" : "meshQuality.error.not-found"));
    if (id) setDone(null);
  };

  const before = done?.result.before;
  const after = done?.result.after;
  const mb = (s: MeshStats) => `${(stlBytes(s.triangles) / 1e6).toFixed(2)} MB`;
  const rows: [string, string, (s: MeshStats) => string][] = [
    ["triangles", t("meshQuality.triangles"), (s) => s.triangles.toLocaleString()],
    ["stl", "STL", mb],
    ["area", t("meshQuality.area"), (s) => `${s.areaMm2.toFixed(1)} mm²`],
    ["volume", t("meshQuality.volume"), (s) => (s.volumeMm3 === undefined ? "—" : `${(s.volumeMm3 / 1000).toFixed(2)} mL`)],
  ];
  const actual = done && before && after ? (after.triangles / before.triangles) * 100 : null;

  return (
    <div style={overlay}>
      <div style={dialog} data-testid="mesh-quality-dialog">
        <div style={header}>
          <span style={{ fontWeight: 600, fontSize: 13 }}>{t("meshQuality.title")}</span>
          <span style={sub}>{obj?.name ?? objectId}</span>
          <div style={{ flex: 1 }} />
          <button style={closeBtn} onClick={onClose} data-testid="mesh-quality-close">✕</button>
        </div>
        <div style={{ padding: "10px 12px 12px", overflowY: "auto" }}>
          <div style={row}>
            <label style={field}>
              {t("meshQuality.keep")}
              <input
                type="number" min={1} max={100} step={1} value={keep} disabled={computing} style={input} data-testid="mesh-quality-keep"
                onChange={(e) => { setKeep(e.target.value); changed(); }}
              />
              %
            </label>
            <label style={field}>
              {t("meshQuality.smoothing")}
              <select
                value={smoothing} disabled={computing} style={select} data-testid="mesh-quality-smoothing"
                onChange={(e) => { setSmoothing(e.target.value as MeshSmoothing); changed(); }}
              >
                {MESH_SMOOTHINGS.map((s) => <option key={s} value={s}>{t(`meshQuality.smoothing.${s}`)}</option>)}
              </select>
            </label>
          </div>
          {done && (
            <table style={table} data-testid="mesh-quality-table">
              <thead>
                <tr><th style={th} /><th style={th}>{t("meshQuality.before")}</th><th style={th}>{t("meshQuality.after")}</th></tr>
              </thead>
              <tbody>
                {rows.map(([key, label, fmt]) => (
                  <tr key={key}>
                    <td style={tdLabel}>{label}</td>
                    <td style={tdValue} data-testid={`mesh-quality-${key}-before`}>{fmt(before!)}</td>
                    <td style={tdValue} data-testid={`mesh-quality-${key}-after`}>{fmt(after!)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {actual !== null && done && actual > done.opts.keepPercent + 1 && (
            <div style={warn} data-testid="mesh-quality-short">{t("meshQuality.short", { percent: actual.toFixed(1) })}</div>
          )}
          <div style={note}>{t("meshQuality.note")}</div>
          {obj?.surfaceValues && <div style={note}>{t("meshQuality.noValues")}</div>}
          {message && <div style={info} data-testid="mesh-quality-message">{message}</div>}
          <div style={row}>
            {computing ? (
              <>
                <span data-testid="mesh-quality-progress">{t("meshQuality.computing", { pct: Math.round((progress ?? 0) * 100) })}</span>
                <button style={btn} onClick={abortMeshQuality} data-testid="mesh-quality-cancel">{t("meshQuality.cancel")}</button>
              </>
            ) : (
              <button style={btn} disabled={!valid} onClick={() => void compute()} data-testid="mesh-quality-compute">{t("meshQuality.compute")}</button>
            )}
            <div style={{ flex: 1 }} />
            <button style={done ? primary : disabled} disabled={!done} onClick={add} data-testid="mesh-quality-add">{t("meshQuality.add")}</button>
          </div>
        </div>
      </div>
    </div>
  );
}

const overlay: React.CSSProperties = { position: "fixed", inset: 0, background: "rgba(0,0,0,0.35)", display: "flex", alignItems: "flex-start", justifyContent: "center", zIndex: 60, paddingTop: 50 };
const dialog: React.CSSProperties = { width: 400, maxWidth: "92vw", maxHeight: "86vh", display: "flex", flexDirection: "column", background: "#14181c", color: "#e6eaee", border: "1px solid #2c343b", borderRadius: 10, boxShadow: "0 8px 32px rgba(0,0,0,0.5)", fontFamily: "system-ui, sans-serif", fontSize: 12 };
const header: React.CSSProperties = { display: "flex", alignItems: "center", gap: 10, padding: "8px 12px", borderBottom: "1px solid #23292f" };
const sub: React.CSSProperties = { color: "#9aa6b2", fontSize: 11, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 200 };
const closeBtn: React.CSSProperties = { background: "transparent", color: "#9aa6b2", border: "none", fontSize: 15, cursor: "pointer" };
const row: React.CSSProperties = { display: "flex", alignItems: "center", gap: 12, marginTop: 8, flexWrap: "wrap" };
const field: React.CSSProperties = { display: "flex", alignItems: "center", gap: 6 };
const input: React.CSSProperties = { width: 56, background: "#1b2126", color: "#e6eaee", border: "1px solid #2c343b", borderRadius: 5, fontSize: 12, padding: "2px 6px" };
const select: React.CSSProperties = { ...input, width: "auto" };
const table: React.CSSProperties = { width: "100%", borderCollapse: "collapse", fontVariantNumeric: "tabular-nums", marginTop: 10 };
const th: React.CSSProperties = { textAlign: "right", color: "#9aa6b2", padding: "3px 6px", fontWeight: 600 };
const tdLabel: React.CSSProperties = { padding: "3px 6px", color: "#9aa6b2", borderBottom: "1px solid #1e242a" };
const tdValue: React.CSSProperties = { padding: "3px 6px", textAlign: "right", borderBottom: "1px solid #1e242a" };
const note: React.CSSProperties = { color: "#9aa6b2", fontSize: 11, marginTop: 8 };
const warn: React.CSSProperties = { color: "#ffb26b", fontSize: 11, marginTop: 8 };
const info: React.CSSProperties = { color: "#8fe08f", fontSize: 11, marginTop: 8 };
const btn: React.CSSProperties = { background: "#26303a", color: "#e6eaee", border: "1px solid #33404b", borderRadius: 5, fontSize: 12, padding: "3px 10px", cursor: "pointer" };
const primary: React.CSSProperties = { ...btn, background: "#0b5cad", border: "1px solid #0b5cad", color: "#fff" };
const disabled: React.CSSProperties = { ...btn, background: "#2c343b", color: "#7f8b96", cursor: "not-allowed" };
