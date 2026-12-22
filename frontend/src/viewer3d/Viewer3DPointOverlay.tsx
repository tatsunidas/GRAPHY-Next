/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 目印（2D の点の ROI）を 3D に重ねる。印は常に手前に描く（奥にある点も見える）。
 * `active` 中のクリックは、印の上なら 2D をその点へ移し、それ以外は表面の点を拾って目印を足す。
 * 座標は患者 LPS mm。「物体を回す」モードの回転は、拾うときに戻し、描くときに掛ける。
 */
import { useEffect, useRef, useState } from "react";
import { useI18n } from "../i18n/i18n";
import type { VtkRenderMode, VtkVolumeView } from "../viewer/vtkVolumeView";
import { makeCameraProjector } from "./volumeCut";
import { makeUnprojector } from "./measure3d";
import { pickPatientPoint, volumeTransformOf } from "./pickInView";
import type { RefPoints } from "./useRefPoints";

const HIT_PX = 9;

export function Viewer3DPointOverlay({ view, active, mode, refPoints }: { view: VtkVolumeView; active: boolean; mode: VtkRenderMode; refPoints: RefPoints }) {
  const { t } = useI18n();
  const svgRef = useRef<SVGSVGElement>(null);
  const [status, setStatus] = useState("");
  const [, setVersion] = useState(0);

  useEffect(() => {
    const bump = () => setVersion((v) => v + 1);
    bump();
    const un = view.onStateChanged(bump);
    let ro: ResizeObserver | null = null;
    if (svgRef.current && typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(bump);
      ro.observe(svgRef.current);
    }
    return () => {
      un();
      ro?.disconnect();
    };
  }, [view]);
  useEffect(() => setStatus(""), [active, mode]);

  const rect = svgRef.current?.getBoundingClientRect();
  const parts = view.getSceneParts();
  const volumeTransform = volumeTransformOf(view);
  const project = rect ? makeCameraProjector(parts.renderer, rect.width, rect.height) : null;
  const shown = refPoints.points
    .filter((p) => p.visible)
    .map((p) => ({ p, at: project?.(volumeTransform(p.lps)) ?? null }))
    .filter((x): x is { p: (typeof x)["p"]; at: [number, number] } => !!x.at);

  const blocked = !refPoints.ctx ? "refPoint.noSpace" : refPoints.connected === false ? "refPoint.no2d" : mode !== "VR" ? "refPoint.vrOnly" : null;

  const onDown = (e: React.PointerEvent) => {
    if (!active || e.button !== 0 || !rect) return;
    e.preventDefault();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const near = shown.find((s) => Math.hypot(s.at[0] - x, s.at[1] - y) <= HIT_PX);
    if (near) {
      setStatus("");
      refPoints.select(near.p.uid);
      return;
    }
    if (blocked) return;
    const ray = makeUnprojector(parts.renderer, rect.width, rect.height)?.(x, y);
    const point = ray ? pickPatientPoint(view, ray, mode) : null;
    if (!point || point === "rotated") {
      setStatus(t(point === "rotated" ? "refPoint.rotatedObject" : "measure.miss"));
      return;
    }
    setStatus("");
    void refPoints.add(point).then((r) => {
      if (!r.ok) setStatus(t(`refPoint.fail.${r.reason}`));
    });
  };

  return (
    <div style={{ position: "absolute", inset: 0, zIndex: 16, pointerEvents: active ? "auto" : "none" }}>
      <svg ref={svgRef} style={svgEl} onPointerDown={onDown} data-testid="viewer3d-points" data-active={active}>
        {shown.map(({ p, at }) => {
          const sel = p.uid === refPoints.selected;
          return (
            <g key={p.uid} data-testid="viewer3d-point" data-label={p.label} data-selected={sel} data-x={at[0]} data-y={at[1]}>
              {/* 黒い縁を下に敷く（白い表面の上でも見えるように） */}
              <circle cx={at[0]} cy={at[1]} r={sel ? 8 : 5} fill="none" stroke="#000" strokeWidth={sel ? 5.5 : 4} />
              <circle cx={at[0]} cy={at[1]} r={sel ? 8 : 5} fill="none" stroke={sel ? "#ffd24a" : "#5fd0ff"} strokeWidth={sel ? 2.5 : 1.8} />
              <circle cx={at[0]} cy={at[1]} r={2} fill={sel ? "#ffd24a" : "#5fd0ff"} stroke="#000" strokeWidth={1} />
              <text x={at[0] + 10} y={at[1] - 6} style={labelText}>
                {p.label}
              </text>
            </g>
          );
        })}
      </svg>
      {active && (
        <div style={hint} data-testid="viewer3d-point-hint">
          {blocked ? t(blocked) : status || t("refPoint.hint")}
        </div>
      )}
    </div>
  );
}

const svgEl: React.CSSProperties = { position: "absolute", inset: 0, width: "100%", height: "100%", touchAction: "none", cursor: "crosshair" };
const labelText = { fill: "#c8efff", fontSize: 12, fontFamily: "system-ui, sans-serif", paintOrder: "stroke", stroke: "rgba(0,0,0,0.75)", strokeWidth: 3 } as React.CSSProperties;
const hint: React.CSSProperties = {
  position: "absolute", bottom: 10, left: "50%", transform: "translateX(-50%)", padding: "5px 10px",
  background: "rgba(20,24,28,0.88)", border: "1px solid #2c343b", borderRadius: 6, fontSize: 11, color: "#c7d0d8",
  maxWidth: "80%", textAlign: "center", pointerEvents: "none",
};
