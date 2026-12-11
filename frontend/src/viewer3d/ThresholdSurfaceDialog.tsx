/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * しきい値で面を作るダイアログ（3D パネル > オブジェクト > しきい値で面を作る）。
 * 画素の値（HU・SUV など表示単位）のしきい値の等値面を、最大 2 面まで 1 回で作る。
 * 作った面は通常のシーンオブジェクトとして、色・透明度・計測・STL 書き出しなどを一覧から扱える。
 */
import { useRef, useState } from "react";
import { useI18n } from "../i18n/i18n";
import { downsampledGeom, SURFACE_RESOLUTIONS, type SurfaceGeom, type SurfaceResolution } from "../viewer/thresholdSurface";
import type { CreateOutcome, SurfaceRowSpec } from "./thresholdSurfaceCommands";

type V3 = [number, number, number];

export interface ThresholdSurfaceDialogProps {
  /** 面 1・面 2 の初期しきい値（窓の中心・上端）。 */
  /** 画素の格子。解像度を下げたときの画素の大きさを出すのに使う。 */
  geom: SurfaceGeom;
  initial: [number, number];
  range: [number, number];
  unit: string;
  memory: { fits: boolean; neededMb: number };
  onCreate: (rows: SurfaceRowSpec[], opts: { smooth: boolean; resolution: SurfaceResolution }, onProgress: (p: number) => void) => Promise<CreateOutcome>;
  onAbort: () => void;
  onClose: () => void;
}

interface RowState {
  enabled: boolean;
  threshold: number;
  color: string;
  opacity: number;
  largestOnly: boolean;
}

const hexToV3 = (hex: string): V3 => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as V3;

const mm = (s: number[]) => s.map((v) => Number(v.toFixed(2))).join("×");

export function ThresholdSurfaceDialog(p: ThresholdSurfaceDialogProps) {
  const { t } = useI18n();
  const [rows, setRows] = useState<RowState[]>([
    { enabled: true, threshold: p.initial[0], color: "#f2c7a6", opacity: 0.4, largestOnly: false },
    { enabled: true, threshold: p.initial[1], color: "#ebe6d1", opacity: 1, largestOnly: false },
  ]);
  const [smooth, setSmooth] = useState(true);
  const [resolution, setResolution] = useState<SurfaceResolution>(1);
  const [computing, setComputing] = useState(false);
  const [progress, setProgress] = useState(0);
  const [message, setMessage] = useState<string | null>(null);
  const aborted = useRef(false);
  const span = p.range[1] - p.range[0];
  const step = span > 200 ? 1 : span > 0 ? span / 1000 : 1;
  const set = (i: number, patch: Partial<RowState>) => setRows((r) => r.map((x, k) => (k === i ? { ...x, ...patch } : x)));
  const active = rows.filter((r) => r.enabled && Number.isFinite(r.threshold));

  const create = async () => {
    setMessage(null);
    aborted.current = false;
    setComputing(true);
    setProgress(0);
    const specs: SurfaceRowSpec[] = active.map((r) => ({
      threshold: r.threshold,
      color: hexToV3(r.color),
      opacity: r.opacity,
      largestOnly: r.largestOnly,
    }));
    const out = await p.onCreate(specs, { smooth, resolution }, setProgress);
    setComputing(false);
    if (!out.ok) {
      if (out.error === "aborted" || aborted.current) setMessage(t("viewer3d.surface.aborted"));
      else if (out.error === "surface-unavailable") setMessage(t("viewer3d.surface.noMemory", { mb: String(out.neededMb ?? "") }));
      else if (out.error === "too-many-triangles") setMessage(t("viewer3d.surface.tooMany", { n: (out.triangles ?? 0).toLocaleString(), max: (out.maxTriangles ?? 0).toLocaleString() }) + (resolution < 4 ? ` ${t("viewer3d.surface.tooMany.resolution")}` : ""));
      else if (out.error === "busy") setMessage(t("viewer3d.surface.busy"));
      else setMessage(t("viewer3d.surface.failed"));
      return;
    }
    const ok = out.results.flatMap((r) => (r.status === "ok" ? [r] : []));
    const made = ok.length;
    const empty = out.results.length - made;
    const tris = ok.reduce((a, r) => a + r.triangles, 0).toLocaleString();
    setMessage(
      empty === 0
        ? t("viewer3d.surface.done", { n: String(made), tris })
        : t("viewer3d.surface.doneEmpty", { n: String(made), e: String(empty), tris }),
    );
  };

  return (
    <div style={backdrop}>
      <div style={panel} data-testid="tsurf-dialog">
        <div style={head}>{t("viewer3d.surface.title")}</div>
        {rows.map((r, i) => (
          <div key={i} style={box}>
            <label style={row}>
              <input
                type="checkbox"
                checked={r.enabled}
                disabled={computing}
                onChange={(e) => set(i, { enabled: e.target.checked })}
                data-testid={`tsurf-row-${i + 1}-enabled`}
              />
              <b>{t("viewer3d.surface.row", { n: String(i + 1) })}</b>
            </label>
            <div style={row}>
              <span style={lbl}>{t("viewer3d.surface.threshold")}</span>
              <input
                type="number"
                step="any"
                value={r.threshold}
                disabled={computing || !r.enabled}
                onChange={(e) => set(i, { threshold: Number(e.target.value) })}
                style={num}
                data-testid={`tsurf-row-${i + 1}-threshold`}
              />
              <span style={unitCss}>{p.unit}</span>
            </div>
            <div style={row}>
              <input
                type="range"
                min={p.range[0]}
                max={p.range[1]}
                step={step}
                value={Math.min(p.range[1], Math.max(p.range[0], r.threshold))}
                disabled={computing || !r.enabled}
                onChange={(e) => set(i, { threshold: Number(e.target.value) })}
                style={{ flex: 1, minWidth: 0 }}
              />
            </div>
            <div style={row}>
              <span style={lbl}>{t("viewer3d.surface.color")}</span>
              <input type="color" value={r.color} disabled={computing || !r.enabled} onChange={(e) => set(i, { color: e.target.value })} />
              <span style={{ ...lbl, marginLeft: 8, width: 56 }}>{t("viewer3d.surface.opacity")}</span>
              <input
                type="range"
                min={0.05}
                max={1}
                step={0.05}
                value={r.opacity}
                disabled={computing || !r.enabled}
                onChange={(e) => set(i, { opacity: Number(e.target.value) })}
                style={{ flex: 1, minWidth: 0 }}
                data-testid={`tsurf-row-${i + 1}-opacity`}
              />
            </div>
            <label style={row}>
              <input
                type="checkbox"
                checked={r.largestOnly}
                disabled={computing || !r.enabled}
                onChange={(e) => set(i, { largestOnly: e.target.checked })}
                data-testid={`tsurf-row-${i + 1}-largest`}
              />
              <span>{t("viewer3d.surface.largestOnly")}</span>
            </label>
          </div>
        ))}
        <label style={row}>
          <input type="checkbox" checked={smooth} disabled={computing} onChange={(e) => setSmooth(e.target.checked)} data-testid="tsurf-smooth" />
          <span>{t("viewer3d.surface.smooth")}</span>
        </label>
        <label style={row}>
          <span>{t("viewer3d.surface.resolution")}</span>
          <select value={resolution} disabled={computing} onChange={(e) => setResolution(Number(e.target.value) as SurfaceResolution)} data-testid="tsurf-resolution">
            {SURFACE_RESOLUTIONS.map((r) => (
              <option key={r} value={r}>
                {r === 1 ? t("viewer3d.surface.resolution.full") : `1/${r}`}
              </option>
            ))}
          </select>
          <span data-testid="tsurf-resolution-spacing">
            {resolution === 1 ? mm(p.geom.spacing) : `${mm(p.geom.spacing)} → ${mm(downsampledGeom(p.geom, resolution).spacing)}`} mm
          </span>
        </label>
        {computing && (
          <div style={row} data-testid="tsurf-progress">
            <span style={{ flex: 1 }}>{t("viewer3d.surface.computing", { pct: String(Math.round(progress * 100)) })}</span>
            <button
              style={btn}
              onClick={() => {
                aborted.current = true;
                p.onAbort();
              }}
              data-testid="tsurf-cancel"
            >
              {t("viewer3d.surface.cancel")}
            </button>
          </div>
        )}
        {!p.memory.fits && (
          <div style={warn} data-testid="tsurf-unavailable">
            {t("viewer3d.surface.noMemory", { mb: String(p.memory.neededMb) })}
          </div>
        )}
        {message && <div style={info} data-testid="tsurf-result">{message}</div>}
        <div style={hint}>{t("viewer3d.surface.note")}</div>
        <div style={foot}>
          <button style={btn} disabled={computing || !p.memory.fits || active.length === 0} onClick={() => void create()} data-testid="tsurf-create">
            {t("viewer3d.surface.create")}
          </button>
          <button style={btn} disabled={computing} onClick={p.onClose} data-testid="tsurf-close">
            {t("common.close")}
          </button>
        </div>
      </div>
    </div>
  );
}

// 面ができた様子を見ながら調整できるよう、暗幕を張らず、左に寄せて置く（外側のクリックは 3D の操作へ通す）。
const backdrop: React.CSSProperties = { position: "fixed", inset: 0, display: "flex", alignItems: "flex-start", justifyContent: "flex-start", padding: "190px 0 0 16px", zIndex: 1000, pointerEvents: "none" };
const panel: React.CSSProperties = { pointerEvents: "auto", boxShadow: "0 6px 24px rgba(0,0,0,0.5)", width: 380, maxHeight: "90vh", overflowY: "auto", background: "#14181c", color: "#e6eaee", border: "1px solid #2c343b", borderRadius: 8, padding: 16, display: "flex", flexDirection: "column", gap: 10, fontFamily: "system-ui, sans-serif", fontSize: 13 };
const head: React.CSSProperties = { fontWeight: 600, fontSize: 14, marginBottom: 2 };
const box: React.CSSProperties = { border: "1px solid #2c343b", borderRadius: 6, padding: 8, display: "flex", flexDirection: "column", gap: 6 };
const row: React.CSSProperties = { display: "flex", alignItems: "center", gap: 8 };
const lbl: React.CSSProperties = { width: 70, flexShrink: 0, color: "#9aa6b2" };
const num: React.CSSProperties = { width: 90, background: "#0d1013", color: "#e6eaee", border: "1px solid #2c343b", borderRadius: 4, padding: "3px 6px" };
const unitCss: React.CSSProperties = { color: "#9aa6b2" };
const hint: React.CSSProperties = { fontSize: 11, color: "#8a97a4", lineHeight: 1.5 };
const warn: React.CSSProperties = { fontSize: 12, color: "#f2b179" };
const info: React.CSSProperties = { fontSize: 12, color: "#9fd3a8" };
const foot: React.CSSProperties = { display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 4 };
const btn: React.CSSProperties = { padding: "6px 14px", background: "#1b2126", color: "#e6eaee", border: "1px solid #2c343b", borderRadius: 5, cursor: "pointer" };
