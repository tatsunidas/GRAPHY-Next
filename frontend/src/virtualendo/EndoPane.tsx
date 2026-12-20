/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 仮想内視鏡ウィンドウの内視鏡パネル。このウィンドウ専用の 3D 表示（`createVtkVolumeView`）を 1 つ持つ。
 * 経路の点が 2 つ以上あると、経路の上に内視鏡のカメラ（`createEndoController`）を置く。左ドラッグ＝見回し、ホイール＝前進・後退。
 * 経路が変わるとカメラを作り直し、位置（始点からの mm）は保つ。ヘッダのボタンかダブルクリックで、パネルを最大化・元に戻す。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "../i18n/i18n";
import { Centerline3D } from "../viewer/centerline";
import { createEndoController, type EndoController, type EndoState } from "../viewer/endoscopy";
import type { OrientationScheme } from "../viewer/orientationScheme";
import type { ResliceVolume, Vec3 } from "../viewer/reslice";
import { SURFACE_SMOOTH_ITERATIONS, SurfaceTooManyError } from "../viewer/thresholdSurface";
import { runSurfaceInWorker, type SurfaceJob } from "../viewer/thresholdSurfaceClient";
import { createVtkVolumeView, isWebGLContextUnavailable, vtkImageDataFromVolume, type VtkVolumeView } from "../viewer/vtkVolumeView";
import { SOFT_TISSUE, lumenOpacity, wallLut, type Lumen } from "./lumen";
import type { Wl } from "./MprPane";
import { SURFACE_GRAY, makeSurfaceActor, type SurfaceActor } from "./surfaceActor";
import { boxAroundPath, boxKey, cropVolume } from "./surfaceCrop";

/** 内視鏡の間の、視線の刻み（通常の刻み＝最小のボクセル間隔に対する比）。 */
const LUMEN_STEP = 0.25;
/** 表面を作り始めるまでの待ち（ms）。境目の値を打っている途中・点を動かしている途中では作らない。 */
const SURFACE_DELAY_MS = 400;

export interface EndoPaneProps {
  volumeId: string;
  scheme: OrientationScheme;
  wl: Wl;
  axes: boolean;
  maximized: boolean;
  onToggleMaximize: () => void;
  /** 経路の制御点（患者座標）。2 点以上で内視鏡のカメラを置く。 */
  points: Vec3[];
  /** 経路の識別子。経路を切り替えても、経路ごとの位置（始点からの mm）を覚える。 */
  pathId: string;
  /** 壁の色（#rrggbb）。null は濃淡のまま。 */
  wallColor: string | null;
  fovDeg: number;
  speedPct: number;
  /** 内腔を透明に・壁を不透明にする境目（内視鏡の間だけ効く）。null なら 3D 表示の既定のまま。 */
  lumen: Lumen | null;
  /** ボリュームの値の範囲。 */
  range: [number, number];
  /** 内腔の描き方。vr＝ボリューム（既定）、surface＝境目の等値面（経路のまわりだけ）。 */
  display: EndoDisplay;
  /** 表面の不透明度（0〜1）。表面表示のときだけ効く。 */
  surfaceOpacity: number;
  /** 表面表示のための画素（断面と同じ体積）。 */
  vol: ResliceVolume;
  /** 内視鏡のカメラができた・消えたときに呼ぶ。 */
  onController: (c: EndoController | null) => void;
  /** 3D 表示ができた・消えたときに呼ぶ。 */
  onView?: (view: VtkVolumeView | null) => void;
}

export type EndoDisplay = "vr" | "surface";
type SurfaceState = { kind: "off" } | { kind: "building"; progress: number } | { kind: "ready"; triangles: number } | { kind: "error"; reason: "tooMany" | "none" | "failed" };

export function EndoPane({ volumeId, scheme, wl, axes, maximized, onToggleMaximize, points, pathId, wallColor, fovDeg, speedPct, lumen, range, display, surfaceOpacity, vol, onController, onView }: EndoPaneProps) {
  const { t } = useI18n();
  const hostRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<VtkVolumeView | null>(null);
  const [ctrl, setCtrl] = useState<EndoController | null>(null);
  const [state, setState] = useState<EndoState | null>(null);
  const arcs = useRef(new Map<string, number>());
  const latest = useRef({ wl, axes, onView, onController, fovDeg, speedPct, wallColor });
  latest.current = { wl, axes, onView, onController, fovDeg, speedPct, wallColor };
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    setError(null);
    let v: VtkVolumeView | null = null;
    let observer: ResizeObserver | null = null;
    try {
      const imageData = vtkImageDataFromVolume(volumeId);
      if (!imageData) throw new Error("no image data");
      v = createVtkVolumeView(host, imageData, { mode: "VR", center: latest.current.wl.center, width: latest.current.wl.width, scheme });
      v.setRotateMode("camera");
      v.setAxesEnabled(latest.current.axes);
      const made = v;
      observer = new ResizeObserver(() => made.resize());
      observer.observe(host);
      setView(v);
      latest.current.onView?.(v);
    } catch (e) {
      setError(t(isWebGLContextUnavailable(e) ? "virtualEndo.endo.webglError" : "virtualEndo.endo.error"));
    }
    return () => {
      latest.current.onView?.(null);
      observer?.disconnect();
      setView(null);
      v?.destroy();
      host.replaceChildren();
    };
  }, [volumeId, scheme, t]);

  useEffect(() => {
    view?.setAxesEnabled(axes);
  }, [view, axes]);

  // 経路 → 内視鏡のカメラ。点列の中身が変わったときだけ作り直す。
  const pointsKey = points.map((p) => p.join(",")).join(";");
  useEffect(() => {
    if (!view || points.length < 2) return;
    const cl = new Centerline3D();
    for (const p of points) cl.addControlPoint([p[0], p[1], p[2]]);
    if (!(cl.getTotalLength() > 0)) return;
    const parts = view.getSceneParts();
    const c = createEndoController({ renderer: parts.renderer, render: parts.render }, cl);
    c.start();
    c.setFovDeg(latest.current.fovDeg);
    c.setSpeedPct(latest.current.speedPct);
    c.setArcMm(Math.min(arcs.current.get(pathId) ?? 0, cl.getTotalLength()));
    const off = c.onChange((s) => {
      arcs.current.set(pathId, s.u * s.lengthMm);
      setState(s);
    });
    setState(c.getState());
    setCtrl(c);
    latest.current.onController(c);
    return () => {
      off();
      latest.current.onController(null);
      setCtrl(null);
      setState(null);
      try {
        c.destroy();
      } catch {
        /* 3D 表示が先に消えている */
      }
      // 経路が無くなったら、全体が見える向きへ戻す
      try {
        view.snapOrientation("COR");
      } catch {
        /* 3D 表示が先に消えている */
      }
    };
    // points は pointsKey で見る
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, pointsKey, pathId]);

  const lumenKey = lumen ? `${lumen.kind}:${lumen.threshold}` : "";

  // 表面表示: 経路のまわりを切り出して、境目の等値面を作る（別スレッド）。できたら、ボリュームを隠して面を出す。
  // 作り直しの間は、前の面を出したままにする。面を出せないときは、ボリューム表示のまま理由を出す。
  const [surface, setSurface] = useState<SurfaceState>({ kind: "off" });
  const shown = useRef<SurfaceActor | null>(null);
  const surfaceOn = display === "surface" && !!ctrl && !!lumen;
  const box = useMemo(() => (surfaceOn ? boxAroundPath(vol, points) : null), [surfaceOn, vol, pointsKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const bKey = boxKey(box);
  const threshold = lumen?.threshold ?? 0;
  const dropSurface = useCallback((v: VtkVolumeView) => {
    const cur = shown.current;
    shown.current = null;
    try {
      if (cur) v.getSceneParts().renderer.removeActor(cur.actor);
      v.setMode("VR");
    } catch {
      /* 3D 表示が先に消えている */
    }
  }, []);
  useEffect(() => {
    if (!view || !surfaceOn) return;
    return () => {
      dropSurface(view);
      setSurface({ kind: "off" });
    };
  }, [view, surfaceOn, dropSurface]);
  useEffect(() => {
    if (!view || !surfaceOn) return;
    if (!box) {
      setSurface({ kind: "error", reason: "none" });
      return;
    }
    let job: SurfaceJob | null = null;
    let alive = true;
    setSurface({ kind: "building", progress: 0 });
    // 値を打っている途中・点を動かしている途中では作り始めない
    const timer = window.setTimeout(() => {
      const { data, geom } = cropVolume(vol, box);
      job = runSurfaceInWorker(data, geom, { threshold, smoothIterations: SURFACE_SMOOTH_ITERATIONS, largestOnly: false }, (p) => alive && setSurface({ kind: "building", progress: p }));
      job.promise.then(
        (res) => {
          if (!alive) return;
          if (!res) {
            dropSurface(view);
            setSurface({ kind: "error", reason: "none" });
            return;
          }
          const next = makeSurfaceActor(res, latest.current.wallColor ?? SURFACE_GRAY);
          const parts = view.getSceneParts();
          if (shown.current) parts.renderer.removeActor(shown.current.actor);
          parts.renderer.addActor(next.actor);
          shown.current = next;
          view.setMode("SURFACE");
          parts.render();
          setSurface({ kind: "ready", triangles: res.tris.length / 3 });
        },
        (e) => {
          if (!alive) return;
          dropSurface(view);
          setSurface({ kind: "error", reason: e instanceof SurfaceTooManyError ? "tooMany" : "failed" });
        },
      );
    }, SURFACE_DELAY_MS);
    return () => {
      alive = false;
      window.clearTimeout(timer);
      job?.abort();
    };
    // box は bKey で見る
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, surfaceOn, bKey, threshold, vol, dropSurface]);
  useEffect(() => {
    if (!view || !shown.current) return;
    shown.current.setColor(wallColor ?? SURFACE_GRAY);
    shown.current.setOpacity(surfaceOpacity);
    view.getSceneParts().render();
  }, [view, wallColor, surfaceOpacity, surface.kind]);
  const surfaceShown = surface.kind === "ready";

  // 内視鏡の間は、内腔を透明に・壁を不透明にして、陰影を付ける。終わったら 3D 表示の既定へ戻す。
  // （面を出している間はボリュームを描かない。ボリューム表示へ戻ったときに、設定し直す）
  useEffect(() => {
    if (!view || !ctrl || !lumen || surfaceShown) return;
    const before = view.getCinematic();
    view.setColorLut(wallLut(wallColor));
    view.setOpacityPoints(lumenOpacity(lumen, range));
    // 法線は値の勾配から取る（不透明度の勾配は、境目のごく薄い層でしか 0 でなく、壁の大半が陰影なしの黒になる）。
    view.setCinematic({ ...before, enabled: true, ambient: 0.3, diffuse: 0.75, specular: 0.15, specularPower: 8, gradientOpacity: false, computeNormalFromOpacity: false, scattering: 0, ambientOcclusion: false });
    // 壁が明るく写る濃淡にする（断面の W/L とは別。内視鏡の間だけ）。
    const w = Math.max(1, 2 * Math.abs(lumen.threshold - SOFT_TISSUE));
    view.setWindowLevel(lumen.kind === "air" ? lumen.threshold - 0.3 * w : SOFT_TISSUE - 0.25 * w, w);
    // 壁は 1 ボクセルほどの厚みでしか勾配（＝陰影の法線）を持たない。視線の刻みを細かくして、壁に入ってすぐの所で止める。
    const mapper = view.getSceneParts().volumeActor?.getMapper?.();
    const step: number | undefined = mapper?.getSampleDistance?.();
    if (mapper && step) mapper.setSampleDistance(step * LUMEN_STEP);
    view.getSceneParts().render();
    return () => {
      try {
        if (mapper && step) mapper.setSampleDistance(step);
        view.setOpacityPoints(null);
        view.setColorLut(null);
        view.setCinematic(before);
        view.setWindowLevel(latest.current.wl.center, latest.current.wl.width);
      } catch {
        /* 3D 表示が先に消えている */
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, ctrl, lumenKey, wallColor, range[0], range[1], surfaceShown]);

  useEffect(() => {
    ctrl?.setFovDeg(fovDeg);
  }, [ctrl, fovDeg]);
  useEffect(() => {
    ctrl?.setSpeedPct(speedPct);
  }, [ctrl, speedPct]);

  const arcMm = state ? state.u * state.lengthMm : 0;
  return (
    <div style={pane} data-testid="ve-endo-pane" data-maximized={maximized ? "1" : "0"} data-active={ctrl ? "1" : "0"} data-arc={arcMm.toFixed(2)} data-length={(state?.lengthMm ?? 0).toFixed(2)} data-playing={state?.playing ? "1" : "0"} data-lumen={ctrl ? lumenKey : ""} data-wall={ctrl && lumen ? (wallColor ?? "gray") : ""} data-path={pathId} data-display={display} data-surface-opacity={surfaceOpacity.toFixed(2)} data-surface={surface.kind === "error" ? `error:${surface.reason}` : surface.kind} data-triangles={surface.kind === "ready" ? surface.triangles : 0}>
      <div style={header} onDoubleClick={onToggleMaximize} data-testid="ve-endo-header">
        <span style={title}>{t("virtualEndo.endo.title")}</span>
        <button
          style={maxBtn}
          onClick={onToggleMaximize}
          onDoubleClick={(e) => e.stopPropagation()}
          title={t(maximized ? "virtualEndo.endo.restore" : "virtualEndo.endo.maximize")}
          aria-label={t(maximized ? "virtualEndo.endo.restore" : "virtualEndo.endo.maximize")}
          aria-pressed={maximized}
          data-testid="ve-endo-maximize"
        >
          {maximized ? "⤡" : "⤢"}
        </button>
      </div>
      <div style={body}>
        <div ref={hostRef} style={host3d} data-testid="ve-endo-view" onContextMenu={(e) => e.preventDefault()} />
        {state && ctrl && <SuperiorArrow arrow={state.arrow} label={t("endo.superior")} />}
        {!error && !ctrl && (
          <div style={emptyHint} data-testid="ve-endo-empty">
            {t("virtualEndo.endo.empty")}
          </div>
        )}
        {(surface.kind === "building" || surface.kind === "error") && (
          <div style={surface.kind === "error" ? surfaceWarn : surfaceNote} role={surface.kind === "error" ? "alert" : "status"} data-testid="ve-endo-surface-status">
            {surface.kind === "building" ? t("virtualEndo.display.building", { pct: Math.round(surface.progress * 100) }) : t(`virtualEndo.display.${surface.reason}`)}
          </div>
        )}
        {error && (
          <div style={errorBox} data-testid="ve-endo-error">
            {error}
          </div>
        )}
      </div>
      {ctrl && state && (
        <div style={controls} data-testid="ve-endo-controls">
          <button style={ctlBtn} onClick={() => ctrl.jumpStart()} title={t("virtualEndo.ctl.start")} aria-label={t("virtualEndo.ctl.start")} data-testid="ve-endo-first">
            ⏮
          </button>
          <button style={ctlBtn} onClick={() => ctrl.togglePlay()} title={t(state.playing ? "virtualEndo.ctl.pause" : "virtualEndo.ctl.play")} aria-label={t(state.playing ? "virtualEndo.ctl.pause" : "virtualEndo.ctl.play")} data-testid="ve-endo-play">
            {state.playing ? "⏸" : "▶"}
          </button>
          <button style={ctlBtn} onClick={() => ctrl.jumpEnd()} title={t("virtualEndo.ctl.end")} aria-label={t("virtualEndo.ctl.end")} data-testid="ve-endo-last">
            ⏭
          </button>
          <input
            type="range"
            min={0}
            max={1000}
            value={Math.round(state.u * 1000)}
            onChange={(e) => ctrl.setArcMm((Number(e.target.value) / 1000) * state.lengthMm)}
            style={{ flex: 1, minWidth: 60 }}
            aria-label={t("virtualEndo.ctl.position")}
            data-testid="ve-endo-slider"
          />
          <span style={readout} data-testid="ve-endo-arc">
            {arcMm.toFixed(1)} / {state.lengthMm.toFixed(1)} mm
          </span>
          <button style={ctlBtn} onClick={() => ctrl.resetLook()} title={t("virtualEndo.ctl.resetLook")} data-testid="ve-endo-reset-look">
            {t("virtualEndo.ctl.resetLook")}
          </button>
        </div>
      )}
    </div>
  );
}

/** 画面の中で、患者の頭側がどちらか。 */
function SuperiorArrow({ arrow, label }: { arrow: [number, number]; label: string }) {
  const len = Math.hypot(arrow[0], arrow[1]) || 1;
  const dx = (arrow[0] / len) * 20;
  const dy = -(arrow[1] / len) * 20;
  const c = 28;
  const ang = Math.atan2(dy, dx);
  const wing = (a: number) => `${c + dx + Math.cos(a) * 7},${c + dy + Math.sin(a) * 7}`;
  return (
    <svg width={56} height={66} style={superior} data-testid="ve-endo-superior" data-dx={dx.toFixed(2)} data-dy={dy.toFixed(2)}>
      <circle cx={c} cy={c} r={25} fill="rgba(0,0,0,0.35)" stroke="#2c343b" />
      <line x1={c} y1={c} x2={c + dx} y2={c + dy} stroke="#39d353" strokeWidth={2.5} />
      <polyline points={`${wing(ang + Math.PI - 0.5)} ${c + dx},${c + dy} ${wing(ang + Math.PI + 0.5)}`} fill="none" stroke="#39d353" strokeWidth={2.5} />
      <text x={c} y={63} fill="#9aa6b2" fontSize={10} textAnchor="middle">
        {label}
      </text>
    </svg>
  );
}

const pane: React.CSSProperties = { flex: 1, position: "relative", minWidth: 0, minHeight: 0, display: "flex", flexDirection: "column", background: "#000", border: "1px solid #3a444e" };
const header: React.CSSProperties = { display: "flex", alignItems: "center", justifyContent: "space-between", padding: "2px 6px", background: "#12161a", borderBottom: "1px solid #23292f", userSelect: "none" };
const title: React.CSSProperties = { fontSize: 12, fontWeight: 600, color: "#e6eaee" };
const maxBtn: React.CSSProperties = { background: "transparent", border: "1px solid #3a444e", borderRadius: 4, color: "#e6eaee", cursor: "pointer", fontSize: 13, lineHeight: 1, padding: "2px 7px" };
const body: React.CSSProperties = { position: "relative", flex: 1, minHeight: 0 };
const host3d: React.CSSProperties = { position: "absolute", inset: 0, touchAction: "none" };
const surfaceNote: React.CSSProperties = { position: "absolute", left: 8, top: 8, padding: "3px 8px", borderRadius: 4, background: "rgba(0,0,0,0.6)", color: "#cfd6dd", fontSize: 11, pointerEvents: "none" };
const surfaceWarn: React.CSSProperties = { ...surfaceNote, color: "#e3c27a", border: "1px solid #5a4a1e", maxWidth: "70%", lineHeight: 1.5, whiteSpace: "pre-line" };
const errorBox: React.CSSProperties = { position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", padding: 16, color: "#f0b4b4", fontSize: 13, textAlign: "center", background: "rgba(0,0,0,0.7)" };
const emptyHint: React.CSSProperties = { position: "absolute", left: 0, right: 0, bottom: 10, textAlign: "center", fontSize: 12, color: "#cfd6dd", pointerEvents: "none", textShadow: "0 0 4px #000", padding: "0 12px" };
const superior: React.CSSProperties = { position: "absolute", left: 8, bottom: 8, pointerEvents: "none" };
const controls: React.CSSProperties = { display: "flex", alignItems: "center", gap: 6, padding: "4px 6px", background: "#12161a", borderTop: "1px solid #23292f" };
const ctlBtn: React.CSSProperties = { background: "#1c2228", color: "#e6eaee", border: "1px solid #3a444e", borderRadius: 4, padding: "2px 8px", cursor: "pointer", fontSize: 12 };
const readout: React.CSSProperties = { fontSize: 11, color: "#aab4be", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" };
