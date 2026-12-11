/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 仮想内視鏡の断面の欄。カメラの位置を通る軸位・冠状・矢状の 3 面を CPU の直交再構成で描き、
 * 位置・視線の向き・経路を重ねる。右ドラッグで 3 面共通の W/L（横＝中心、縦＝幅。3D の表示と同じ）。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "../i18n/i18n";
import type { EndoController, EndoPose } from "../viewer/endoscopy";
import { renderPanelSlice, type OrthoAxis, type PanelLayout } from "../viewer/orthoMpr";
import type { ResliceVolume, Vec3 } from "../viewer/reslice";
import { resliceVolumeFromCache, volumeDefaultVoi } from "../viewer/slicer";
import { setEndoSectionsLeft } from "./endoSectionsStore";
import { ENDO_SECTION_AXES, markerPoint, orientationLetters, pathRuns, sectionLayout, viewArrow } from "./endoMprOverlay";

type Wl = { center: number; width: number };

/** W/L の初期値が無いボリュームは、間引いて読んだ値の範囲にする。 */
function rangeWl(vol: ResliceVolume): Wl {
  const data = vol.data;
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < data.length; i += 97) {
    const v = data[i];
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return hi > lo ? { center: (lo + hi) / 2, width: hi - lo } : { center: 0, width: 1 };
}

export function EndoMprPanel({
  controller,
  volumeId,
  loadVolume = resliceVolumeFromCache,
  loadVoi = volumeDefaultVoi,
}: {
  controller: EndoController;
  volumeId: string;
  loadVolume?: (id: string) => ResliceVolume | null;
  loadVoi?: (id: string) => Wl | null;
}) {
  const { t } = useI18n();
  const vol = useMemo(() => loadVolume(volumeId), [volumeId, loadVolume]);
  const layouts = useMemo(() => (vol ? ENDO_SECTION_AXES.map((a) => sectionLayout(vol, a)) : null), [vol]);
  const path = useMemo(() => controller.samplePath(1), [controller]);
  const [wl, setWl] = useState<Wl | null>(null);
  const [pose, setPose] = useState<EndoPose | null>(() => controller.getPose());
  const drag = useRef<{ x: number; y: number } | null>(null);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const report = () => setEndoSectionsLeft(el.getBoundingClientRect().left);
    report();
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(report) : null;
    ro?.observe(el);
    window.addEventListener("resize", report);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", report);
      setEndoSectionsLeft(null);
    };
  }, []);

  useEffect(() => {
    setWl(vol ? (loadVoi(volumeId) ?? rangeWl(vol)) : null);
  }, [vol, volumeId, loadVoi]);

  // 姿勢の変化は、描画 1 回につき 1 度にまとめる。
  useEffect(() => {
    let raf = 0;
    setPose(controller.getPose());
    const off = controller.onChange(() => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        setPose(controller.getPose());
      });
    });
    return () => {
      off();
      if (raf) cancelAnimationFrame(raf);
    };
  }, [controller]);

  return (
    <div
      ref={root}
      style={column}
      data-testid="endo-mpr-panel"
      onContextMenu={(e) => e.preventDefault()}
      onPointerDown={(e) => {
        if (e.button !== 2) return;
        drag.current = { x: e.clientX, y: e.clientY };
        e.currentTarget.setPointerCapture?.(e.pointerId);
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        const dx = e.clientX - d.x;
        const dy = e.clientY - d.y;
        drag.current = { x: e.clientX, y: e.clientY };
        setWl((w) => w && { center: w.center + (dx * w.width) / 256, width: Math.max(1, w.width * (1 - dy / 256)) });
      }}
      onPointerUp={() => (drag.current = null)}
    >
      {!vol || !layouts ? (
        <div style={note}>{t("endo.sectionsUnavailable")}</div>
      ) : (
        pose &&
        wl &&
        ENDO_SECTION_AXES.map((axis, i) => <Section key={axis} axis={axis} vol={vol} layout={layouts[i]} pose={pose} path={path} wl={wl} />)
      )}
    </div>
  );
}

const SHORT: Record<OrthoAxis, string> = { axial: "ax", coronal: "cor", sagittal: "sag" };
const TITLE: Record<OrthoAxis, string> = { axial: "Axial", coronal: "Coronal", sagittal: "Sagittal" };

function Section({ axis, vol, layout, pose, path, wl }: { axis: OrthoAxis; vol: ResliceVolume; layout: PanelLayout; pose: EndoPose; path: Vec3[]; wl: Wl }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [x, y, z] = pose.position;
  const W = layout.widthPx;
  const H = layout.heightPx;

  // 断面は位置と W/L が変わったときだけ描き直す（見回しでは矢印だけ動く）。
  useEffect(() => {
    const ctx = canvas.current?.getContext("2d");
    if (!ctx) return;
    const image = ctx.createImageData(W, H);
    image.data.set(renderPanelSlice(vol, layout, [x, y, z], wl));
    ctx.putImageData(image, 0, 0);
  }, [vol, layout, x, y, z, wl, W, H]);

  const [mx, my] = markerPoint(layout, pose.position);
  const arrow = viewArrow(layout, pose.forward);
  const len = Math.max(W, H) * 0.16;
  const ex = mx + arrow.dx * len;
  const ey = my + arrow.dy * len;
  const letters = orientationLetters(layout);
  const k = SHORT[axis];
  const r = Math.max(W, H) / 70;
  const angle = Math.atan2(arrow.dy, arrow.dx);
  const head = Math.min(len * Math.hypot(arrow.dx, arrow.dy) * 0.5, r * 3);

  return (
    <div style={cell} data-testid={`endo-mpr-${k}`}>
      <canvas ref={canvas} width={W} height={H} style={fill} />
      <svg style={fill} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid meet">
        {pathRuns(layout, pose.position, path).map((run, i) => (
          <polyline key={i} points={run.points} fill="none" stroke="#39d353" strokeWidth={1.5} strokeOpacity={run.near ? 0.95 : 0.3} vectorEffect="non-scaling-stroke" />
        ))}
        <g stroke="#ff6900" strokeWidth={2} fill="none">
          <line data-testid={`endo-mpr-arrow-${k}`} x1={mx} y1={my} x2={ex} y2={ey} vectorEffect="non-scaling-stroke" />
          <path
            d={`M ${ex - head * Math.cos(angle - 0.5)} ${ey - head * Math.sin(angle - 0.5)} L ${ex} ${ey} L ${ex - head * Math.cos(angle + 0.5)} ${ey - head * Math.sin(angle + 0.5)}`}
            vectorEffect="non-scaling-stroke"
          />
          <circle data-testid={`endo-mpr-marker-${k}`} cx={mx} cy={my} r={r} vectorEffect="non-scaling-stroke" />
        </g>
      </svg>
      <span style={{ ...tag, left: 4, top: 2 }}>{TITLE[axis]}</span>
      <span style={{ ...tag, left: 4, top: "50%" }}>{letters.left}</span>
      <span style={{ ...tag, right: 4, top: "50%" }}>{letters.right}</span>
      <span style={{ ...tag, left: "50%", top: 2 }}>{letters.top}</span>
      <span style={{ ...tag, left: "50%", bottom: 2 }}>{letters.bottom}</span>
    </div>
  );
}

const column: React.CSSProperties = {
  width: "clamp(180px, 24vw, 340px)",
  flexShrink: 0,
  display: "flex",
  flexDirection: "column",
  gap: 2,
  background: "#000",
  borderLeft: "1px solid #23292f",
  minHeight: 0,
  userSelect: "none",
};
const cell: React.CSSProperties = { position: "relative", flex: 1, minHeight: 0, overflow: "hidden" };
const fill: React.CSSProperties = { position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "contain" };
const tag: React.CSSProperties = { position: "absolute", color: "#c7d0d8", fontSize: 11, textShadow: "0 0 3px #000, 0 0 3px #000", pointerEvents: "none" };
const note: React.CSSProperties = { color: "#9aa6b2", fontSize: 12, padding: 12 };
