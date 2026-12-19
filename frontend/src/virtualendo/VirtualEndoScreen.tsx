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
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AppStatus } from "../api";
import { useI18n } from "../i18n/i18n";
import { isTextEntryTarget } from "../shortcuts/registry";
import { Centerline3D } from "../viewer/centerline";
import type { EndoController, EndoPose } from "../viewer/endoscopy";
import { useLaunchReload, type LaunchCtxLike } from "../viewer/launchReload";
import { volumeCenterWorld, type OrthoAxis } from "../viewer/orthoMpr";
import type { Vec3 } from "../viewer/reslice";
import type { VtkVolumeView } from "../viewer/vtkVolumeView";
import { EndoPane } from "./EndoPane";
import { loadVirtualEndoVolume, type LoadedVolume } from "./loadVolume";
import { suggestLumen, type Lumen, type LumenKind } from "./lumen";
import { dataRange } from "./loadVolume";
import { MprPane, type PaneEndo, type PanePath, type Wl } from "./MprPane";
import { addPoint, clearPoints, commitMove, movePointLive, redoPath, removePoint, resetPath, reversePoints, selectPoint, undoPath, updatePath, usePath } from "./pathStore";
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

/** 経路の曲線の点列（断面に描く用。約 0.5 mm 間隔、多くても 4000 点）。2 点未満・長さ 0 は空。 */
export function samplePath(points: Vec3[]): Vec3[] {
  if (points.length < 2) return [];
  const cl = new Centerline3D();
  for (const p of points) cl.addControlPoint([p[0], p[1], p[2]]);
  const total = cl.getTotalLength();
  if (!(total > 0)) return [];
  const n = Math.min(4000, Math.max(2, Math.ceil(total / 0.5) + 1));
  return Array.from({ length: n }, (_, i) => {
    const q = cl.frameAt((total * i) / (n - 1), "ROTATION_MINIMIZING").position;
    return [q[0], q[1], q[2]] as Vec3;
  });
}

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
  const path = usePath();
  const samples = useMemo(() => samplePath(path.points), [path.points]);
  const [ctrl, setCtrl] = useState<EndoController | null>(null);
  const [pose, setPose] = useState<EndoPose | null>(null);
  const [follow, setFollow] = useState(true);
  const [fovDeg, setFovDeg] = useState(90);
  const [speedPct, setSpeedPct] = useState(100);
  /** 内腔の境目。利用者が決めた値（null なら、経路の上の値から自動で決める）。 */
  const [lumenUser, setLumenUser] = useState<Lumen | null>(null);
  const lumenAuto = useMemo(() => (loaded ? suggestLumen(loaded.vol, samples) : null), [loaded, samples]);
  const lumen = lumenUser ?? lumenAuto;
  const range = useMemo<[number, number]>(() => (loaded ? dataRange(loaded.vol.data) : [0, 1]), [loaded]);
  const followRef = useRef(follow);
  followRef.current = follow;

  // ウィンドウを開くたびに、経路は空から始める。
  useEffect(() => resetPath(), []);

  // 内視鏡の位置・視線を断面へ。位置が進んだら、3 面をその位置へ合わせる（追従）。
  useEffect(() => {
    if (!ctrl) {
      setPose(null);
      return;
    }
    let lastArc = NaN;
    const read = () => {
      const p = ctrl.getPose();
      setPose(p);
      if (p && followRef.current && Math.abs(p.arcMm - lastArc) > 1e-6) setCenter([p.position[0], p.position[1], p.position[2]]);
      if (p) lastArc = p.arcMm;
    };
    read();
    return ctrl.onChange(read);
  }, [ctrl]);

  // キー: Delete＝選択中の点を消す、Ctrl/⌘+Z＝元に戻す、Ctrl/⌘+Y・Shift+Z＝やり直す、Space＝再生・停止。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTextEntryTarget(e.target)) return;
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      if (e.key === "Delete" || e.key === "Backspace") {
        updatePath((s) => (s.selected === null ? s : removePoint(s, s.selected)));
      } else if (mod && k === "z" && !e.shiftKey) updatePath(undoPath);
      else if (mod && (k === "y" || (k === "z" && e.shiftKey))) updatePath(redoPath);
      else if (e.key === " " && ctrl) ctrl.togglePlay();
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ctrl]);

  const panePath: PanePath = useMemo(
    () => ({
      points: path.points,
      selected: path.selected,
      samples,
      onAdd: (p, index) => updatePath((s) => addPoint(s, p, index ?? undefined)),
      onSelect: (i) => updatePath((s) => selectPoint(s, i)),
      onMoveLive: (i, p) => updatePath((s) => movePointLive(s, i, p)),
      onMoveCommit: (before) => updatePath((s) => commitMove(s, before)),
      onDelete: (i) => updatePath((s) => removePoint(s, i)),
    }),
    [path.points, path.selected, samples],
  );
  const paneEndo: PaneEndo | null = useMemo(
    () => (ctrl && pose ? { position: pose.position, forward: pose.forward, lengthMm: pose.lengthMm, onArcMm: (mm) => ctrl.setArcMm(mm), onLook: (d) => ctrl.setLookDirection(d) } : null),
    [ctrl, pose],
  );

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

  const pathMenu: MenuEntry[] = [
    { label: t("virtualEndo.path.undo"), onClick: () => updatePath(undoPath), testId: "ve-menu-undo", disabled: path.undo.length === 0 },
    { label: t("virtualEndo.path.redo"), onClick: () => updatePath(redoPath), testId: "ve-menu-redo", disabled: path.redo.length === 0 },
    { label: t("virtualEndo.path.reverse"), onClick: () => updatePath(reversePoints), testId: "ve-menu-reverse", disabled: path.points.length < 2 },
    { label: t("virtualEndo.path.clear"), onClick: () => updatePath(clearPoints), testId: "ve-menu-clear", disabled: path.points.length === 0 },
    { label: t("virtualEndo.path.follow"), onClick: () => setFollow((v) => !v), testId: "ve-menu-follow", checked: follow },
  ];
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
      <VirtualEndoMenuBar view={viewMenu} path={pathMenu} />
      <div style={bodyWrap}>
        <SidePanel side="left" open={leftOpen} onToggle={toggleLeft} title={t("virtualEndo.panel.sections")} openLabel={t("virtualEndo.panel.open")} closeLabel={t("virtualEndo.panel.close")}>
          <div>
            <div style={caption} data-testid="ve-path-count" data-n={path.points.length}>
              {t("virtualEndo.path.count", { n: path.points.length })}
              {samples.length > 1 && pose ? ` ・ ${pose.lengthMm.toFixed(1)} mm` : ""}
            </div>
            {path.points.length === 0 ? (
              <div style={hint} data-testid="ve-path-empty">
                {t("virtualEndo.path.empty")}
              </div>
            ) : (
              <div style={list} data-testid="ve-path-list">
                {path.points.map((p, i) => (
                  <div
                    key={i}
                    style={path.selected === i ? { ...row, background: "#26323d" } : row}
                    onClick={() => {
                      updatePath((s) => selectPoint(s, i));
                      setCenter([p[0], p[1], p[2]]);
                    }}
                    data-testid={`ve-path-row-${i}`}
                    data-pos={p.map((c) => c.toFixed(3)).join(",")}
                    aria-selected={path.selected === i}
                  >
                    <span style={{ width: 22, color: "#ff8a1f" }}>{i + 1}</span>
                    <span style={{ flex: 1, fontVariantNumeric: "tabular-nums" }}>
                      {fmt(p[0])}, {fmt(p[1])}, {fmt(p[2])}
                    </span>
                    <button
                      style={rowDel}
                      onClick={(e) => {
                        e.stopPropagation();
                        updatePath((s) => removePoint(s, i));
                      }}
                      title={t("virtualEndo.path.delete")}
                      aria-label={t("virtualEndo.path.delete")}
                      data-testid={`ve-path-del-${i}`}
                    >
                      ✕
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
            <button style={btn} onClick={() => updatePath(undoPath)} disabled={path.undo.length === 0} data-testid="ve-path-undo">
              {t("virtualEndo.path.undo")}
            </button>
            <button style={btn} onClick={() => updatePath(redoPath)} disabled={path.redo.length === 0} data-testid="ve-path-redo">
              {t("virtualEndo.path.redo")}
            </button>
            <button style={btn} onClick={() => updatePath(reversePoints)} disabled={path.points.length < 2} data-testid="ve-path-reverse">
              {t("virtualEndo.path.reverse")}
            </button>
            <button style={btn} onClick={() => updatePath(clearPoints)} disabled={path.points.length === 0} data-testid="ve-path-clear">
              {t("virtualEndo.path.clear")}
            </button>
          </div>
          <label style={check}>
            <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} data-testid="ve-follow-check" />
            {t("virtualEndo.path.follow")}
          </label>
          <div style={hint}>{t("virtualEndo.path.hint")}</div>
          <hr style={rule} />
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
                    path={panePath}
                    endo={paneEndo}
                  />
                </div>
              ))}
              <div style={maximized ? { ...slot, gridColumn: "1 / 3", gridRow: "1 / 3" } : slot}>
                <EndoPane volumeId={loaded.volumeId} scheme={loaded.scheme} wl={wl} axes={axes} maximized={maximized} onToggleMaximize={toggleMaximize} onView={onView} points={path.points} lumen={lumen} range={range} fovDeg={fovDeg} speedPct={speedPct} onController={setCtrl} />
              </div>
            </div>
          )}
        </div>

        <SidePanel side="right" open={rightOpen} onToggle={toggleRight} title={t("virtualEndo.panel.endo")} openLabel={t("virtualEndo.panel.open")} closeLabel={t("virtualEndo.panel.close")}>
          <label style={check}>
            <input type="checkbox" checked={axes} onChange={(e) => setAxes(e.target.checked)} data-testid="ve-axes-check" />
            {t("virtualEndo.menu.axes")}
          </label>
          <div style={field}>
            <span style={caption}>{t("virtualEndo.lumen.title")}</span>
            <select
              style={input}
              value={lumen?.kind ?? "air"}
              disabled={!lumen}
              onChange={(e) => lumen && setLumenUser({ ...lumen, kind: e.target.value as LumenKind })}
              aria-label={t("virtualEndo.lumen.title")}
              data-testid="ve-lumen-kind"
            >
              <option value="air">{t("virtualEndo.lumen.air")}</option>
              <option value="contrast">{t("virtualEndo.lumen.contrast")}</option>
            </select>
            <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
              <span style={caption}>{t("virtualEndo.lumen.threshold")}</span>
              <input
                type="number"
                style={{ ...input, width: 76 }}
                value={lumen?.threshold ?? ""}
                disabled={!lumen}
                step={10}
                onChange={(e) => lumen && Number.isFinite(e.target.valueAsNumber) && setLumenUser({ ...lumen, threshold: e.target.valueAsNumber })}
                aria-label={t("virtualEndo.lumen.threshold")}
                data-testid="ve-lumen-threshold"
              />
              <button style={btn} disabled={!lumenUser} onClick={() => setLumenUser(null)} title={t("virtualEndo.lumen.autoHint")} data-testid="ve-lumen-auto">
                {t("virtualEndo.lumen.auto")}
              </button>
            </div>
            <div style={hint} data-testid="ve-lumen-hint">
              {lumen ? t(lumenUser ? "virtualEndo.lumen.manual" : "virtualEndo.lumen.autoHint") : t("virtualEndo.lumen.none")}
            </div>
          </div>
          <label style={field}>
            <span style={caption}>
              {t("virtualEndo.fov")} {fovDeg}°
            </span>
            <input type="range" min={20} max={150} step={5} value={fovDeg} onChange={(e) => setFovDeg(Number(e.target.value))} data-testid="ve-fov" />
          </label>
          <label style={field}>
            <span style={caption}>
              {t("virtualEndo.speed")} {speedPct}%
            </span>
            <input type="range" min={10} max={400} step={10} value={speedPct} onChange={(e) => setSpeedPct(Number(e.target.value))} data-testid="ve-speed" />
          </label>
          <div>
            <div style={caption}>{t("virtualEndo.snap")}</div>
            <div style={{ display: "flex", gap: 4 }}>
              {(["AX", "COR", "SAG"] as const).map((k) => (
                <button key={k} style={btn} disabled={phase !== "ready" || !!ctrl} onClick={() => viewRef.current?.snapOrientation(k)} data-testid={`ve-snap-${k.toLowerCase()}`}>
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
const list: React.CSSProperties = { maxHeight: 220, overflowY: "auto", border: "1px solid #23292f", borderRadius: 4 };
const row: React.CSSProperties = { display: "flex", alignItems: "center", gap: 4, padding: "2px 6px", cursor: "pointer", fontSize: 11 };
const rowDel: React.CSSProperties = { background: "transparent", border: "none", color: "#8b96a1", cursor: "pointer", fontSize: 11, padding: "0 2px" };
const rule: React.CSSProperties = { width: "100%", border: "none", borderTop: "1px solid #23292f", margin: 0 };
const input: React.CSSProperties = { background: "#1c2228", color: "#e6eaee", border: "1px solid #3a444e", borderRadius: 4, padding: "2px 6px", fontSize: 12 };
const field: React.CSSProperties = { display: "flex", flexDirection: "column", gap: 2 };
