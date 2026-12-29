/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** Slicer の計測の表示: 正面の面に重ねる形と、右の「幾何の一覧」。 */
import { useEffect, useRef, useState } from "react";
import { useI18n } from "../i18n/i18n";
import { measureGeometry, type LpsPoint, type PatientGeometry } from "../viewer/patientGeometry";
import { worldToPanelPixel, type PanelLayout } from "../viewer/orthoMpr";
import type { SlicerGeometry } from "../viewer/slicer";
import { onSection, type MeasureTool, type ShapeRow } from "./slicerMeasure";

const COLOR: Record<ShapeRow["type"], string> = {
  point: "#ff5d8f", plane: "#c792ea", curve: "#4cc2ff", contour: "#4cc2ff", angle: "#9ef01a", distance: "#ffd166",
};

/** 断面の上にある形だけを描く（別の深さ・向きの形は出さない）。 */
export function SlicerMeasureOverlay({
  layout, section, rows, draft, tool, selected, tolMm,
}: {
  layout: PanelLayout;
  section: SlicerGeometry;
  rows: ShapeRow[];
  draft: LpsPoint[];
  tool: MeasureTool;
  selected: string | null;
  tolMm: number;
}) {
  // 面の画素は画面に拡大して出るので、丸と文字は画面の画素で大きさを決めて割り戻す。
  const ref = useRef<SVGSVGElement>(null);
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const read = () => {
      const rect = el.getBoundingClientRect();
      const s = Math.min(rect.width / layout.widthPx, rect.height / layout.heightPx);
      if (s > 0) setScale(s);
    };
    read();
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, [layout.widthPx, layout.heightPx]);
  const r = 3.5 / scale;
  const font = 13 / scale;
  const px = (p: LpsPoint) => worldToPanelPixel(layout, p);
  const path = (points: LpsPoint[]) => points.map((p) => px(p).join(",")).join(" ");
  const draftOn = draft.length && onSection(draft, section, tolMm) ? draft : [];
  return (
    <svg
      ref={ref}
      style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none" }}
      viewBox={`0 0 ${layout.widthPx} ${layout.heightPx}`}
      preserveAspectRatio="xMidYMid meet"
      data-testid="slicer-measure-overlay"
    >
      {rows.filter((row) => row.type !== "plane" && onSection(row.points, section, tolMm)).map((row) => {
        const color = COLOR[row.type];
        const width = row.id === selected ? 3 : 1.5;
        const anchor = px(row.points[row.type === "angle" ? 1 : 0]);
        return (
          <g key={row.id} data-testid="slicer-shape">
            {row.type === "contour" ? (
              <polygon points={path(row.points)} fill="none" stroke={color} strokeWidth={width} vectorEffect="non-scaling-stroke" />
            ) : (
              <polyline points={path(row.points)} fill="none" stroke={color} strokeWidth={width} vectorEffect="non-scaling-stroke" />
            )}
            {row.points.map((p, i) => <circle key={i} cx={px(p)[0]} cy={px(p)[1]} r={r} fill={color} />)}
            <text x={anchor[0] + r * 2} y={anchor[1] - r * 2} fill={color} fontSize={font} fontWeight={700} stroke="#000" strokeWidth={3 / scale} paintOrder="stroke">
              {row.type === "point" ? `${row.label} ${row.value === "—" ? "" : row.value}` : row.type === "contour" ? row.label : row.value}
            </text>
          </g>
        );
      })}
      {draftOn.length > 0 && (
        <g data-testid="slicer-draft">
          <polyline points={path(draftOn)} fill="none" stroke={tool === "select" ? "#fff" : COLOR[tool]} strokeWidth={1.5} strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />
          {draftOn.map((p, i) => <circle key={i} cx={px(p)[0]} cy={px(p)[1]} r={r} fill="#fff" />)}
        </g>
      )}
    </svg>
  );
}

function ContourValues({ shape }: { shape: PatientGeometry }) {
  const { t } = useI18n();
  const c = measureGeometry(shape).contour;
  if (!c) return null;
  const mm = (v: number | null, unit: string) => (v === null ? "—" : `${v.toFixed(1)} ${unit}`);
  const values: [string, string][] = [
    ["area", mm(c.areaMm2, "mm²")],
    ["perimeter", mm(c.perimeterMm, "mm")],
    ["maxDiameter", mm(c.maxDiameterMm, "mm")],
    ["minWidth", mm(c.minWidthMm, "mm")],
    ["areaDiameter", mm(c.areaDiameterMm, "mm")],
    ["perimeterDiameter", mm(c.perimeterDiameterMm, "mm")],
  ];
  return (
    <div style={detail} data-testid="slicer-contour-values">
      {values.map(([key, value]) => (
        <div key={key} style={detailRow}>
          <span style={muted}>{t(`slicer.value.${key}`)}</span>
          <span data-testid={`slicer-value-${key}`}>{value}</span>
        </div>
      ))}
      <div style={{ ...muted, fontSize: 11 }}>{t("slicer.value.minWidthHint")}</div>
      {c.selfIntersecting && <div style={{ color: "#ffb454" }}>{t("slicer.value.selfIntersecting")}</div>}
    </div>
  );
}

export function SlicerGeometryList({
  rows, geometry, selected, basePlaneId, saveError, onPick, onRemove, onBasePlane, onAddPlane,
}: {
  rows: ShapeRow[];
  geometry: PatientGeometry[];
  selected: string | null;
  basePlaneId: string | null;
  saveError: boolean;
  onPick: (row: ShapeRow) => void;
  onRemove: (id: string) => void;
  onBasePlane: (id: string) => void;
  onAddPlane: () => void;
}) {
  const { t } = useI18n();
  const shape = geometry.find((g) => g.id === selected);
  return (
    <div style={list} data-testid="slicer-geometry-list">
      <div style={{ fontWeight: 700 }}>{t("slicer.list.title")}</div>
      <button type="button" style={button} data-testid="slicer-add-plane" title={t("slicer.list.addPlaneHint")} onClick={onAddPlane}>
        {t("slicer.list.addPlane")}
      </button>
      {saveError && <div style={{ color: "#ff8080" }} data-testid="slicer-save-error">{t("slicer.list.saveFailed")}</div>}
      {rows.length === 0 && <div style={muted}>{t("slicer.list.empty")}</div>}
      {rows.map((row) => (
        <div
          key={row.id}
          style={{ ...item, ...(row.id === selected ? itemOn : null) }}
          data-testid="slicer-list-row"
          data-type={row.type}
          onClick={() => onPick(row)}
        >
          <span style={{ color: COLOR[row.type] }}>●</span>
          <span style={{ flex: 1 }}>{row.label}</span>
          {row.type === "plane" ? (
            <label style={muted} onClick={(e) => e.stopPropagation()}>
              <input type="radio" name="slicer-base-plane" checked={row.id === basePlaneId} onChange={() => onBasePlane(row.id)} />
              {t("slicer.list.basePlane")}
            </label>
          ) : (
            <span data-testid="slicer-list-value">{row.value}</span>
          )}
          <button
            type="button"
            style={removeBtn}
            data-testid="slicer-list-remove"
            aria-label={t("slicer.list.remove", { name: row.label })}
            title={t("slicer.list.remove", { name: row.label })}
            onClick={(e) => { e.stopPropagation(); onRemove(row.id); }}
          >
            ✕
          </button>
        </div>
      ))}
      {shape?.kind === "contour" && <ContourValues shape={shape} />}
    </div>
  );
}

const list: React.CSSProperties = { width: 300, flexShrink: 0, overflowY: "auto", padding: 8, display: "flex", flexDirection: "column", gap: 6, background: "#1d222a", color: "#e8eaed", fontSize: 12 };
const muted: React.CSSProperties = { color: "#8b939d" };
const button: React.CSSProperties = { padding: "4px 8px", background: "#232932", color: "#e8eaed", border: "1px solid #3a424d", borderRadius: 5, cursor: "pointer" };
const item: React.CSSProperties = { display: "flex", alignItems: "center", gap: 6, padding: "4px 6px", border: "1px solid transparent", borderRadius: 4, cursor: "pointer" };
const itemOn: React.CSSProperties = { background: "#2a3644", border: "1px solid #4cc2ff" };
const removeBtn: React.CSSProperties = { background: "none", border: "none", color: "#8b939d", cursor: "pointer" };
const detail: React.CSSProperties = { borderTop: "1px solid #3a424d", paddingTop: 6, display: "flex", flexDirection: "column", gap: 3 };
const detailRow: React.CSSProperties = { display: "flex", justifyContent: "space-between", gap: 8 };
