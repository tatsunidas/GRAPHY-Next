/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 3D 物体（ROI・メッシュ）の表面に、表示中の画像の値を色で貼る操作と凡例。
 *
 * <p>色は赤（範囲の下端）→青（上端）の 1 本だけ（`vesselColorMap`）。値の意味は解釈しない（閾値・正常/異常を持たない）。
 * 値が取れない頂点（ボリュームの外）は**グレー**で、凡例に「値なし」と出す（補間で埋めない）。
 */
import { useEffect, useState } from "react";
import { useI18n } from "../i18n/i18n";
import { applySurfaceValues, canApplyPluginValues, canApplySurfaceValues, clearSurfaceValues } from "./scene3d";
import type { SceneObject } from "./scene3dStore";
import { cssRgb, legendStops, NO_VALUE_RGB } from "./vesselColorMap";
import { isUsableRange } from "./surfaceValues";

const fmt = (v: number): string => (Math.abs(v) >= 1000 || Number.isInteger(v) ? v.toFixed(0) : v.toFixed(2));

export function SurfaceValuesControls({ obj }: { obj: SceneObject }) {
  const { t } = useI18n();
  const sv = obj.surfaceValues;
  const [lo, setLo] = useState("");
  const [hi, setHi] = useState("");
  const [msg, setMsg] = useState("");
  useEffect(() => {
    if (sv) {
      setLo(fmt(sv.range[0]));
      setHi(fmt(sv.range[1]));
    }
  }, [sv?.range[0], sv?.range[1]]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setMsg(""), [obj.id]);
  if (obj.kind !== "roi" && obj.kind !== "mesh") return null;

  const can = canApplySurfaceValues(obj.id);
  const pv = obj.pluginValues;
  const canPlugin = !!pv && canApplyPluginValues(obj.id);
  const src = sv?.source ?? "image";
  const commit = (): void => {
    const a = Number(lo);
    const b = Number(hi);
    if (!isUsableRange([a, b])) {
      setMsg(t("scene3d.values.rangeInvalid"));
      return;
    }
    setMsg(applySurfaceValues(obj.id, [a, b], src) ? "" : t("scene3d.values.failed"));
  };
  const sw = (on: boolean): React.CSSProperties => (on ? btnActive : btn);
  const none = sv ? sv.count - sv.finiteCount : 0;
  const stops = legendStops(24);
  const gradient = `linear-gradient(to top, ${stops.map((s) => `${cssRgb(s.rgb)} ${(s.t * 100).toFixed(1)}%`).join(", ")})`;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 4 }} data-testid="scene3d-values">
      <div style={row}>
        <span style={label}>{t("scene3d.values")}</span>
        <button
          data-testid="scene3d-color-solid"
          style={sw(!sv)}
          title={t("scene3d.values.solid.hint")}
          onClick={() => {
            setMsg("");
            clearSurfaceValues(obj.id);
          }}
        >
          {t("scene3d.values.solid")}
        </button>
        <button
          data-testid="scene3d-color-values"
          style={{ ...sw(src === "image" && !!sv), opacity: can ? 1 : 0.5, cursor: can ? "pointer" : "not-allowed" }}
          disabled={!can}
          title={can ? t("scene3d.values.image.hint") : t("scene3d.values.unavailable")}
          onClick={() => setMsg(applySurfaceValues(obj.id) ? "" : t("scene3d.values.failed"))}
        >
          {t("scene3d.values.image")}
        </button>
        {canPlugin && pv && (
          <button
            data-testid="scene3d-color-plugin"
            style={{ ...sw(src === "plugin" && !!sv), opacity: canPlugin ? 1 : 0.5, cursor: canPlugin ? "pointer" : "not-allowed" }}
            disabled={!canPlugin}
            title={t("scene3d.values.plugin.hint", { name: pv.producer.name })}
            onClick={() => setMsg(applySurfaceValues(obj.id, pv.range, "plugin") ? "" : t("scene3d.values.failed"))}
          >
            {t("scene3d.values.plugin", { name: pv.producer.name })}
          </button>
        )}
      </div>
      {sv && (
        <>
          <div style={row}>
            <input data-testid="scene3d-values-min" style={numInput} value={lo} onChange={(e) => setLo(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && commit()} aria-label={t("scene3d.values.min")} />
            <span style={label}>–</span>
            <input data-testid="scene3d-values-max" style={numInput} value={hi} onChange={(e) => setHi(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && commit()} aria-label={t("scene3d.values.max")} />
            <button data-testid="scene3d-values-auto" style={sw(sv.auto)} title={t("scene3d.values.auto.hint")} onClick={() => setMsg(applySurfaceValues(obj.id, undefined, src) ? "" : t("scene3d.values.failed"))}>
              {t("scene3d.values.auto")}
            </button>
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "stretch" }} data-testid="scene3d-values-legend">
            <div style={{ width: 14, minHeight: 56, borderRadius: 3, background: gradient, border: "1px solid #2c343b" }} />
            <div style={{ display: "flex", flexDirection: "column", justifyContent: "space-between", fontSize: 11, color: "#c7d0d8", fontVariantNumeric: "tabular-nums" }}>
              <span data-testid="scene3d-values-legend-max">{fmt(sv.range[1])} {sv.unit}</span>
              <span style={{ color: "#8b97a3" }}>{t("scene3d.values.vertices", { n: String(sv.finiteCount), total: String(sv.count) })}</span>
              <span data-testid="scene3d-values-legend-min">{fmt(sv.range[0])} {sv.unit}</span>
            </div>
          </div>
          {none > 0 && (
            <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11, color: "#8b97a3" }} data-testid="scene3d-values-none">
              <span style={{ width: 12, height: 12, borderRadius: 2, background: cssRgb(NO_VALUE_RGB), border: "1px solid #2c343b" }} />
              {t("scene3d.values.none", { n: String(none) })}
            </div>
          )}
        </>
      )}
      {pv && (
        <div style={{ fontSize: 11, color: "#8b97a3", lineHeight: 1.4 }} data-testid="scene3d-values-provenance">
          <div>{t("scene3d.values.plugin.from", { name: pv.producer.name, version: pv.producer.version, label: pv.label })}</div>
          {pv.disclaimer && <div data-testid="scene3d-values-disclaimer" style={{ color: "#c7d0d8", whiteSpace: "pre-wrap" }}>{pv.disclaimer}</div>}
        </div>
      )}
      {msg && <div style={{ fontSize: 11, color: "#ff9b9b" }} data-testid="scene3d-values-msg">{msg}</div>}
    </div>
  );
}

const row: React.CSSProperties = { display: "flex", alignItems: "center", gap: 4 };
const label: React.CSSProperties = { fontSize: 10, color: "#8b97a3", marginRight: 2 };
const btn: React.CSSProperties = { flex: 1, padding: "4px 4px", background: "#1b2126", color: "#c7d0d8", border: "1px solid #2c343b", borderRadius: 4, cursor: "pointer", fontSize: 11 };
const btnActive: React.CSSProperties = { ...btn, background: "#0b5cad", color: "#fff", border: "1px solid #0b5cad" };
const numInput: React.CSSProperties = { width: 64, padding: "3px 4px", background: "#12171b", color: "#dbe2e8", border: "1px solid #2c343b", borderRadius: 4, fontSize: 11 };
