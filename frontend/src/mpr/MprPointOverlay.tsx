/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * MPR の 1 面に目印（2D の点の ROI）を重ねる層と、目印の操作の帯。点の持ち主は 2D 窓（`viewer/pointBridge.ts`）。
 * 印は、面から半断面の間隔より離れた点には出さない。層はクリックを受けず、打つ間だけ面の要素で先取りする。
 */
import { useEffect, useRef, useState } from "react";
import { Enums } from "@cornerstonejs/core";
import { useI18n } from "../i18n/i18n";
import { focalSection } from "../viewer/mprMaskOverlay";
import type { Vec3 } from "../viewer/mprMaskGeometry";
import { isInsideVolume, isOnSection, stepAlong } from "../viewer/mprPointGeometry";
import type { RefPoints } from "../viewer3d/useRefPoints";

const HIT_PX = 9;

export interface PointViewport {
  canvasToWorld(c: [number, number]): ArrayLike<number>;
  worldToCanvas(w: Vec3): ArrayLike<number>;
  getCamera(): { focalPoint?: ArrayLike<number>; viewPlaneNormal?: ArrayLike<number> };
  getImageData(): { direction: ArrayLike<number>; spacing: ArrayLike<number>; dimensions: ArrayLike<number>; origin: ArrayLike<number> } | undefined;
}

export interface MprPointOverlayProps {
  hostRef: React.RefObject<HTMLDivElement>;
  viewport: () => PointViewport | null;
  refPoints: RefPoints;
  placing: boolean;
  /** 断面でない表示（VR）では何も出さない。 */
  hidden: boolean;
  onPlace: (lps: Vec3) => void;
  onOutside: () => void;
}

interface Mark {
  uid: string;
  label: string;
  x: number;
  y: number;
}

export function marksOnSection(vp: PointViewport, points: RefPoints["points"]): Mark[] {
  const { focalPoint, viewPlaneNormal } = vp.getCamera();
  const image = vp.getImageData();
  if (!focalPoint || !viewPlaneNormal || !image) return [];
  const step = stepAlong(image, viewPlaneNormal);
  return points
    .filter((p) => p.visible && isOnSection(p.lps, focalPoint, viewPlaneNormal, step))
    .map((p) => {
      const [x, y] = Array.from(vp.worldToCanvas(p.lps));
      return { uid: p.uid, label: p.label, x, y };
    });
}

export function MprPointOverlay({ hostRef, viewport, refPoints, placing, hidden, onPlace, onOutside }: MprPointOverlayProps) {
  const [, setVersion] = useState(0);
  const vp = hidden ? null : viewport();
  const marks = vp ? marksOnSection(vp, refPoints.points) : [];

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const bump = () => setVersion((v) => v + 1);
    const events = [Enums.Events.CAMERA_MODIFIED, Enums.Events.IMAGE_RENDERED] as string[];
    for (const e of events) el.addEventListener(e, bump);
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(bump);
    ro?.observe(el);
    bump();
    return () => {
      for (const e of events) el.removeEventListener(e, bump);
      ro?.disconnect();
    };
  }, [hostRef]);

  // 打つ間は、左ボタンの押下を cornerstone（十字線）より先に取る。ホイールや右・中ボタンはそのまま通る。
  const latest = useRef({ viewport, refPoints, onPlace, onOutside });
  latest.current = { viewport, refPoints, onPlace, onOutside };
  useEffect(() => {
    const el = hostRef.current;
    if (!el || !placing || hidden) return;
    const down = (e: MouseEvent) => {
      if (e.button !== 0 || e.shiftKey || e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      e.stopPropagation();
      const now = latest.current;
      const v = now.viewport();
      const image = v?.getImageData();
      if (!v || !image) return;
      const rect = el.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const near = marksOnSection(v, now.refPoints.points).find((m) => Math.hypot(m.x - x, m.y - y) <= HIT_PX);
      if (near) {
        now.refPoints.select(near.uid);
        return;
      }
      const s = focalSection(v);
      const world = [0, 1, 2].map((q) => s.origin[q] + x * s.du[q] + y * s.dv[q]) as Vec3;
      if (isInsideVolume(image, image.origin, world)) now.onPlace(world);
      else now.onOutside();
    };
    el.addEventListener("mousedown", down, true);
    el.style.cursor = "crosshair";
    return () => {
      el.removeEventListener("mousedown", down, true);
      el.style.cursor = "";
    };
  }, [hostRef, placing, hidden]);

  if (hidden) return null;
  return (
    <svg style={svgEl} data-testid="mpr-points">
      {marks.map((m) => {
        const sel = m.uid === refPoints.selected;
        return (
          <g key={m.uid} data-testid="mpr-point" data-label={m.label} data-selected={sel} data-x={m.x} data-y={m.y}>
            {/* 黒い縁を下に敷く（白い組織の上でも見えるように） */}
            <circle cx={m.x} cy={m.y} r={sel ? 9 : 7} fill="none" stroke="#000" strokeWidth={4.5} />
            <circle cx={m.x} cy={m.y} r={sel ? 9 : 7} fill="none" stroke="#ffd400" strokeWidth={sel ? 3 : 2} />
            <circle cx={m.x} cy={m.y} r={2} fill="#ffd400" stroke="#000" strokeWidth={1} />
            <text x={m.x + 11} y={m.y - 7} style={labelText}>
              {m.label}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

export interface MprPointBarProps {
  refPoints: RefPoints;
  placing: boolean;
  onTogglePlace: () => void;
  onGo: (uid: string) => void;
  /** 打てない表示のとき、その理由の i18n キー。 */
  placeBlocked: string | null;
  /** 直前の操作の失敗の i18n キー。 */
  failure: string | null;
}

export function MprPointBar({ refPoints, placing, onTogglePlace, onGo, placeBlocked, failure }: MprPointBarProps) {
  const { t } = useI18n();
  const { points, connected, ctx, selected } = refPoints;
  const unavailable = !ctx ? "refPoint.noSpace" : connected === false ? "refPoint.no2d" : null;
  const current = points.find((p) => p.uid === selected)?.uid ?? "";
  const [picked, setPicked] = useState("");
  useEffect(() => {
    if (current) setPicked(current);
  }, [current]);
  const chosen = points.find((p) => p.uid === picked)?.uid ?? points[0]?.uid ?? "";
  const note = unavailable ?? failure ?? (placing ? null : placeBlocked);

  return (
    <span style={bar} data-testid="mpr-point-bar">
      <b style={labelStyle}>{t("mpr.points.label")}</b>
      <button
        type="button"
        style={placing ? btnOn : btn}
        aria-pressed={placing}
        disabled={!placing && (!!unavailable || !!placeBlocked)}
        title={placeBlocked ? t(placeBlocked) : undefined}
        onClick={onTogglePlace}
        data-testid="mpr-point-place"
      >
        {t(placing ? "mpr.points.stop" : "mpr.points.place")}
      </button>
      <select style={select} value={chosen} disabled={!points.length} onChange={(e) => setPicked(e.target.value)} aria-label={t("mpr.points.select")} data-testid="mpr-point-select">
        {!points.length && <option value="">{t("mpr.points.none")}</option>}
        {points.map((p) => (
          <option key={p.uid} value={p.uid}>
            {p.label}
          </option>
        ))}
      </select>
      <button type="button" style={btn} disabled={!chosen} onClick={() => onGo(chosen)} data-testid="mpr-point-go">
        {t("mpr.points.go")}
      </button>
      {note && (
        <span style={noteText} title={t(note)} data-testid="mpr-point-note">
          {t(note)}
        </span>
      )}
    </span>
  );
}

const svgEl: React.CSSProperties = { position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none", overflow: "hidden", zIndex: 5 };
const labelText = { fill: "#ffd400", fontSize: 13, fontWeight: 700, fontFamily: "system-ui, sans-serif", paintOrder: "stroke", stroke: "rgba(0,0,0,0.8)", strokeWidth: 3 } as React.CSSProperties;
const bar: React.CSSProperties = { display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0, fontFamily: "system-ui, sans-serif" };
const labelStyle: React.CSSProperties = { whiteSpace: "nowrap" };
const btn: React.CSSProperties = { background: "#1b2126", color: "#e6eaee", border: "1px solid #2c343b", borderRadius: 5, fontSize: 12, padding: "1px 8px", cursor: "pointer", whiteSpace: "nowrap" };
const btnOn: React.CSSProperties = { ...btn, background: "#0b5cad", border: "1px solid #2f6db5", color: "#fff" };
const select: React.CSSProperties = { ...btn, maxWidth: 140 };
const noteText: React.CSSProperties = { color: "#c9a96a", fontSize: 11, maxWidth: 320, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" };
