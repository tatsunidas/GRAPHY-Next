/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 仮想内視鏡ウィンドウ。断面 3 面（経路を引く）＋内視鏡パネルの 2×2 と、左右の畳める機能パネル。
 *
 * 起動: 開く側が選択中のスタディ／シリーズを `localStorage("graphy-virtualendo-ctx")` に書き、
 * desktop=`openViewer("virtualendo")` / web=`window.open("#virtualendo")` で開く（`virtualEndoCtx.ts`）。
 * 断面は患者座標（LPS mm）の自前の幾何で描き（`MprPane`）、内視鏡パネルはこのウィンドウ専用の 3D 表示を持つ（`EndoPane`）。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { AppStatus } from "../api";
import { useI18n } from "../i18n/i18n";
import { useLaunchReload, type LaunchCtxLike } from "../viewer/launchReload";
import { volumeCenterWorld, type OrthoAxis } from "../viewer/orthoMpr";
import type { Vec3 } from "../viewer/reslice";
import type { VtkVolumeView } from "../viewer/vtkVolumeView";
import { EndoPane } from "./EndoPane";
import { loadVirtualEndoVolume, type LoadedVolume } from "./loadVolume";
import { MprPane, type Wl } from "./MprPane";
import { SidePanel, usePanelOpen } from "./SidePanel";
import { VIRTUAL_ENDO_CTX_KEY, readVirtualEndoCtx } from "./virtualEndoCtx";
import { VirtualEndoMenuBar, type MenuEntry } from "./VirtualEndoMenuBar";

/** 面ごとの色（枠と、ほかの面に出る十字線）。 */
export const PLANE_COLORS: Record<OrthoAxis, string> = { axial: "#e0b23a", coronal: "#4fb3e8", sagittal: "#6bd48a" };
const PANES: { axis: OrthoAxis; labelKey: string }[] = [
  { axis: "axial", labelKey: "mpr.axial" },
  { axis: "coronal", labelKey: "mpr.coronal" },
  { axis: "sagittal", labelKey: "mpr.sagittal" },
];

type Phase = "loading" | "error" | "ready";

export function VirtualEndoScreen({ status }: { status: AppStatus | null }) {
  const { t } = useI18n();
  const mode = status?.mode === "standalone" ? "standalone" : "web";
  const [phase, setPhase] = useState<Phase>("loading");
  const [message, setMessage] = useState("");
  const [loaded, setLoaded] = useState<LoadedVolume | null>(null);
  const [center, setCenter] = useState<Vec3>([0, 0, 0]);
  const [wl, setWl] = useState<Wl>({ center: 40, width: 400 });
  const [crosshair, setCrosshair] = useState(true);
  const [axes, setAxes] = useState(true);
  const [maximized, setMaximized] = useState(false);
  const [resetKey, setResetKey] = useState(0);
  const [leftOpen, toggleLeft] = usePanelOpen("left");
  const [rightOpen, toggleRight] = usePanelOpen("right");
  const viewRef = useRef<VtkVolumeView | null>(null);

  const loadedCtxRef = useRef<LaunchCtxLike | null>(null);
  useLaunchReload(VIRTUAL_ENDO_CTX_KEY, loadedCtxRef);
  const startedRef = useRef(false);

  useEffect(() => {
    // status（mode）が決まってから 1 回だけ読む。
    if (!status || startedRef.current) return;
    startedRef.current = true;
    const ctx = readVirtualEndoCtx();
    if (!ctx) {
      setPhase("error");
      setMessage(t("virtualEndo.noContext"));
      return;
    }
    loadedCtxRef.current = ctx;
    setPhase("loading");
    setMessage(t("virtualEndo.loading"));
    void loadVirtualEndoVolume(ctx, mode, t).then((r) => {
      if (!r.ok) {
        setPhase("error");
        setMessage(r.message);
        return;
      }
      setLoaded(r.value);
      setCenter(volumeCenterWorld(r.value.vol));
      setWl(r.value.wl);
      setPhase("ready");
    });
  }, [status, mode, t]);

  useEffect(() => {
    document.title = loaded ? `${t("virtualEndo.title")} — ${loaded.title}` : t("virtualEndo.title");
  }, [loaded, t]);

  const resetView = useCallback(() => {
    if (!loaded) return;
    setCenter(volumeCenterWorld(loaded.vol));
    setWl(loaded.wl);
    setResetKey((k) => k + 1);
  }, [loaded]);
  const toggleMaximize = useCallback(() => setMaximized((v) => !v), []);
  const onView = useCallback((v: VtkVolumeView | null) => {
    viewRef.current = v;
  }, []);

  const viewMenu: MenuEntry[] = [
    { label: t("virtualEndo.menu.leftPanel"), onClick: toggleLeft, testId: "ve-menu-left-panel", checked: leftOpen },
    { label: t("virtualEndo.menu.rightPanel"), onClick: toggleRight, testId: "ve-menu-right-panel", checked: rightOpen },
    { label: t("virtualEndo.menu.maximizeEndo"), onClick: toggleMaximize, testId: "ve-menu-maximize", checked: maximized, disabled: phase !== "ready" },
    { label: t("virtualEndo.menu.crosshair"), onClick: () => setCrosshair((v) => !v), testId: "ve-menu-crosshair", checked: crosshair },
    { label: t("virtualEndo.menu.axes"), onClick: () => setAxes((v) => !v), testId: "ve-menu-axes", checked: axes },
    { label: t("virtualEndo.menu.resetView"), onClick: resetView, testId: "ve-menu-reset", disabled: phase !== "ready" },
  ];

  const fmt = (v: number) => v.toFixed(1);
  return (
    <div style={root} data-testid="ve-screen" data-phase={phase}>
      <div style={header}>
        <strong>{t("virtualEndo.title")}</strong>
        <span style={{ color: "#aab4be" }} data-testid="ve-series-title">
          {loaded?.title ?? ""}
        </span>
        {loaded?.tiltDeg != null && <span style={chip}>{t("virtualEndo.tilt", { deg: loaded.tiltDeg.toFixed(1) })}</span>}
      </div>
      <VirtualEndoMenuBar view={viewMenu} />
      <div style={bodyWrap}>
        <SidePanel side="left" open={leftOpen} onToggle={toggleLeft} title={t("virtualEndo.panel.sections")} openLabel={t("virtualEndo.panel.open")} closeLabel={t("virtualEndo.panel.close")}>
          <label style={check}>
            <input type="checkbox" checked={crosshair} onChange={(e) => setCrosshair(e.target.checked)} data-testid="ve-crosshair-check" />
            {t("virtualEndo.menu.crosshair")}
          </label>
          <div>
            <div style={caption}>{t("virtualEndo.position")}</div>
            <div style={mono} data-testid="ve-position">
              {phase === "ready" ? `L ${fmt(center[0])}  P ${fmt(center[1])}  S ${fmt(center[2])} mm` : "—"}
            </div>
          </div>
          <div>
            <div style={caption}>W/L</div>
            <div style={mono} data-testid="ve-wl">
              {phase === "ready" ? `W ${Math.round(wl.width)} / L ${Math.round(wl.center)}` : "—"}
            </div>
          </div>
          <button style={btn} onClick={resetView} disabled={phase !== "ready"} data-testid="ve-reset-view">
            {t("virtualEndo.menu.resetView")}
          </button>
          <div style={hint}>{t("virtualEndo.sections.hint")}</div>
        </SidePanel>

        <div style={main}>
          {phase !== "ready" || !loaded ? (
            <div style={stateBox} data-testid={phase === "error" ? "ve-error" : "ve-loading"} role={phase === "error" ? "alert" : "status"}>
              {message}
            </div>
          ) : (
            <div style={grid} data-testid="ve-grid">
              {PANES.map((p) => (
                <div key={p.axis} style={{ ...slot, display: maximized ? "none" : "flex" }}>
                  <MprPane
                    axis={p.axis}
                    label={t(p.labelKey)}
                    vol={loaded.vol}
                    center={center}
                    wl={wl}
                    scheme={loaded.scheme}
                    colors={PLANE_COLORS}
                    crosshair={crosshair}
                    resetKey={resetKey}
                    onCenter={setCenter}
                    onWl={setWl}
                  />
                </div>
              ))}
              <div style={maximized ? { ...slot, gridColumn: "1 / 3", gridRow: "1 / 3" } : slot}>
                <EndoPane volumeId={loaded.volumeId} scheme={loaded.scheme} wl={wl} axes={axes} maximized={maximized} onToggleMaximize={toggleMaximize} onView={onView} />
              </div>
            </div>
          )}
        </div>

        <SidePanel side="right" open={rightOpen} onToggle={toggleRight} title={t("virtualEndo.panel.endo")} openLabel={t("virtualEndo.panel.open")} closeLabel={t("virtualEndo.panel.close")}>
          <label style={check}>
            <input type="checkbox" checked={axes} onChange={(e) => setAxes(e.target.checked)} data-testid="ve-axes-check" />
            {t("virtualEndo.menu.axes")}
          </label>
          <div>
            <div style={caption}>{t("virtualEndo.snap")}</div>
            <div style={{ display: "flex", gap: 4 }}>
              {(["AX", "COR", "SAG"] as const).map((k) => (
                <button key={k} style={btn} disabled={phase !== "ready"} onClick={() => viewRef.current?.snapOrientation(k)} data-testid={`ve-snap-${k.toLowerCase()}`}>
                  {k}
                </button>
              ))}
            </div>
          </div>
          <button style={btn} onClick={toggleMaximize} disabled={phase !== "ready"} data-testid="ve-maximize-btn" aria-pressed={maximized}>
            {t(maximized ? "virtualEndo.endo.restore" : "virtualEndo.endo.maximize")}
          </button>
        </SidePanel>
      </div>
    </div>
  );
}

const root: React.CSSProperties = { position: "fixed", inset: 0, display: "flex", flexDirection: "column", background: "#000", color: "#e6eaee", fontFamily: "system-ui, sans-serif" };
const header: React.CSSProperties = { display: "flex", alignItems: "center", gap: 12, padding: "6px 12px", background: "#14181c", borderBottom: "1px solid #23292f", fontSize: 13 };
const chip: React.CSSProperties = { fontSize: 11, color: "#d9a441", border: "1px solid #5a4a1e", borderRadius: 10, padding: "1px 8px" };
const bodyWrap: React.CSSProperties = { flex: 1, minHeight: 0, display: "flex" };
const main: React.CSSProperties = { flex: 1, minWidth: 0, minHeight: 0, display: "flex" };
const grid: React.CSSProperties = { flex: 1, minWidth: 0, minHeight: 0, display: "grid", gridTemplateColumns: "1fr 1fr", gridTemplateRows: "1fr 1fr", gap: 2, padding: 2 };
const slot: React.CSSProperties = { minWidth: 0, minHeight: 0, display: "flex" };
const stateBox: React.CSSProperties = { flex: 1, display: "flex", alignItems: "center", justifyContent: "center", padding: 24, fontSize: 14, color: "#cfd6dd", textAlign: "center", whiteSpace: "pre-line" };
const check: React.CSSProperties = { display: "flex", alignItems: "center", gap: 6, cursor: "pointer" };
const caption: React.CSSProperties = { fontSize: 11, color: "#8b96a1", marginBottom: 2 };
const mono: React.CSSProperties = { fontVariantNumeric: "tabular-nums", fontSize: 12 };
const btn: React.CSSProperties = { background: "#1c2228", color: "#e6eaee", border: "1px solid #3a444e", borderRadius: 5, padding: "4px 10px", cursor: "pointer", fontSize: 12 };
const hint: React.CSSProperties = { fontSize: 11, color: "#8b96a1", lineHeight: 1.5 };
