/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 平滑化ダイアログ（View メニュー > 平滑化（VR））。
 * σ（mm）のガウス平滑化したコピーを VR・MIP・MINIP の描画にだけ使う。元の画素・計測・切り取りは変わらない。
 */
import { useEffect, useState } from "react";
import { useI18n } from "../i18n/i18n";
import type { VtkVolumeView } from "../viewer/vtkVolumeView";
import { SMOOTHING_MAX_MM } from "../viewer/volumeSmoothing";

export function SmoothingDialog({ view, onClose }: { view: VtkVolumeView; onClose: () => void }) {
  const { t } = useI18n();
  const s = useSmoothingState(view);
  const step = 0.5;
  return (
    <div style={backdrop} onMouseDown={onClose}>
      <div style={panel} onMouseDown={(e) => e.stopPropagation()} data-testid="smooth-dialog">
        <div style={head}>{t("viewer3d.smooth.title")}</div>
        <label style={row}>
          <span style={lbl}>{t("viewer3d.smooth.sigma")}</span>
          <input
            type="range"
            min={0}
            max={SMOOTHING_MAX_MM}
            step={step}
            value={s.sigmaMm}
            disabled={s.computing}
            onChange={(e) => view.setSmoothing(Number(e.target.value))}
            style={rng}
            data-testid="smooth-sigma"
          />
          <span style={val} data-testid="smooth-sigma-value">
            {s.sigmaMm === 0 ? t("viewer3d.smooth.off") : `${s.sigmaMm.toFixed(1)} mm`}
          </span>
        </label>
        {s.computing && (
          <div style={row} data-testid="smooth-progress">
            <span style={{ flex: 1 }}>
              {t("viewer3d.smooth.computing", { pct: String(Math.round(s.progress * 100)) })}
            </span>
            <button style={btn} onClick={() => view.cancelSmoothing()} data-testid="smooth-cancel">
              {t("viewer3d.smooth.cancel")}
            </button>
          </div>
        )}
        {s.unavailable && (
          <div style={warn} data-testid="smooth-unavailable">
            {s.unavailable.reason === "memory"
              ? t("viewer3d.smooth.noMemory", { mb: String(s.unavailable.neededMb ?? "") })
              : t("viewer3d.smooth.failed")}
          </div>
        )}
        <div style={hint}>{t("viewer3d.smooth.note")}</div>
        <div style={hint}>{t("viewer3d.smooth.scope")}</div>
        <div style={foot}>
          <button style={btn} onClick={onClose} data-testid="smooth-close">
            {t("common.close")}
          </button>
        </div>
      </div>
    </div>
  );
}

function useSmoothingState(view: VtkVolumeView) {
  const [s, setS] = useState(() => view.getSmoothing());
  useEffect(() => {
    setS(view.getSmoothing());
    return view.onSmoothingChanged(() => setS(view.getSmoothing()));
  }, [view]);
  return s;
}

const backdrop: React.CSSProperties = {
  position: "fixed",
  inset: 0,
  background: "rgba(0,0,0,0.4)",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  zIndex: 1000,
};
const panel: React.CSSProperties = {
  width: 360,
  background: "#14181c",
  color: "#e6eaee",
  border: "1px solid #2c343b",
  borderRadius: 8,
  padding: 16,
  display: "flex",
  flexDirection: "column",
  gap: 10,
  fontFamily: "system-ui, sans-serif",
  fontSize: 13,
};
const head: React.CSSProperties = { fontWeight: 600, fontSize: 14, marginBottom: 4 };
const row: React.CSSProperties = { display: "flex", alignItems: "center", gap: 8 };
const lbl: React.CSSProperties = { width: 60, flexShrink: 0, color: "#9aa6b2" };
const rng: React.CSSProperties = { flex: 1, minWidth: 0 };
const val: React.CSSProperties = { width: 64, textAlign: "right", fontVariantNumeric: "tabular-nums" };
const hint: React.CSSProperties = { fontSize: 11, color: "#8a97a4", lineHeight: 1.5 };
const warn: React.CSSProperties = { fontSize: 12, color: "#f2b179" };
const foot: React.CSSProperties = { display: "flex", justifyContent: "flex-end", marginTop: 6 };
const btn: React.CSSProperties = {
  padding: "6px 14px",
  background: "#1b2126",
  color: "#e6eaee",
  border: "1px solid #2c343b",
  borderRadius: 5,
  cursor: "pointer",
};
