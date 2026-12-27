/**
 * MPR 画面の 3D MIP パネル。MPR が組んだボリュームを pure-vtk で最大値投影し、3 面の交点を目印で示す。
 * 回転・ズームはこのパネルの中だけで、3 面には影響しない。
 */
import type { ToneRender } from "../viewer/toneCurve";
import { windowFromRange } from "../viewer/voiFunction";
import { useEffect, useRef, useState } from "react";
import { useI18n } from "../i18n/i18n";
import {
  createVtkVolumeView,
  isWebGLContextUnavailable,
  vtkImageDataFromVolume,
  type VtkVolumeView,
} from "../viewer/vtkVolumeView";
import { createCrossMarker, type CrossMarker } from "../viewer/vtkCrossMarker";
import { makeCameraProjector } from "../viewer3d/volumeCut";
import { publishMpr3dControl } from "../viewer/debugApi";
import type { Vec3 } from "../viewer/mprCrossPoint";
import type { SnapKind } from "../viewer/cameraSnap";
import type { OrientationScheme } from "../viewer/orientationScheme";

export interface Mpr3dPanelProps {
  volumeId: string;
  scheme: OrientationScheme;
  /** 3 面の交点（患者 LPS mm）。 */
  point: Vec3 | null;
  /** 3 面の窓（表示値の下限・上限）。 */
  voi: { lower: number; upper: number } | null;
  /** 画像が指定する階調（SIGMOID・VOI LUT）。 */
  tone?: ToneRender | null;
  /** 目印の X・Y・Z 軸の線の色。 */
  colors: readonly (readonly [number, number, number])[];
  /** ダブルクリックで指した位置（患者 LPS mm）。 */
  onPick: (point: Vec3) => void;
}

const SNAPS: { kind: SnapKind; id: string; labelKey: string }[] = [
  { kind: "COR", id: "cor", labelKey: "mpr.view3d.snap.cor" },
  { kind: "SAG", id: "sag", labelKey: "mpr.view3d.snap.sag" },
  { kind: "AX", id: "ax", labelKey: "mpr.view3d.snap.ax" },
];

// SIGMOID の範囲は窓との約束が違う。
const toWindow = (voi: { lower: number; upper: number }, tone: ToneRender | null | undefined) =>
  windowFromRange(voi, tone?.kind === "sigmoid" ? "SIGMOID" : "LINEAR");

export function Mpr3dPanel({ volumeId, scheme, point, voi, tone, colors, onPick }: Mpr3dPanelProps) {
  const { t } = useI18n();
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<VtkVolumeView | null>(null);
  const markerRef = useRef<CrossMarker | null>(null);
  const latest = useRef({ point, voi, tone, colors });
  latest.current = { point, voi, tone, colors };
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    setError(null);
    let view: VtkVolumeView | null = null;
    let observer: ResizeObserver | null = null;
    try {
      const imageData = vtkImageDataFromVolume(volumeId);
      if (!imageData) throw new Error("no image data");
      const range = imageData.getPointData().getScalars().getRange() as [number, number];
      const win = latest.current.voi ? toWindow(latest.current.voi, latest.current.tone) : { center: (range[0] + range[1]) / 2, width: range[1] - range[0] };
      view = createVtkVolumeView(host, imageData, { mode: "MIP", center: win.center, width: win.width, scheme, tone: latest.current.tone });
      // 目印と画が一緒に回るように、被写体ではなくカメラを回す。
      view.setRotateMode("camera");
      view.setParallelProjection(true);
      view.snapOrientation("COR");
      const spacing = imageData.getSpacing() as number[];
      const radius = Math.min(4, Math.max(1, Math.min(...spacing) * 3));
      const marker = createCrossMarker(view.getSceneParts(), radius, latest.current.colors);
      marker.setCenter(latest.current.point);
      viewRef.current = view;
      markerRef.current = marker;
      observer = new ResizeObserver(() => viewRef.current?.resize());
      observer.observe(host);
      publishMpr3dControl({
        getState: () => {
          const parts = viewRef.current?.getSceneParts();
          const p = latest.current.point;
          const project = parts ? makeCameraProjector(parts.renderer, host.clientWidth, host.clientHeight) : null;
          return {
            center: p,
            screen: p && project ? project(p) : null,
            window: viewRef.current ? { center: viewRef.current.getState().center, width: viewRef.current.getState().width } : null,
          };
        },
        setMarkerVisible: (on) => markerRef.current?.setVisible(on),
      });
    } catch (e) {
      setError(t(isWebGLContextUnavailable(e) ? "mpr.view3d.webglError" : "mpr.view3d.error"));
    }
    return () => {
      publishMpr3dControl(null);
      observer?.disconnect();
      markerRef.current?.destroy();
      markerRef.current = null;
      viewRef.current = null;
      view?.destroy();
      host.replaceChildren();
    };
  }, [volumeId, scheme, t]);

  useEffect(() => {
    markerRef.current?.setCenter(point);
  }, [point]);

  useEffect(() => {
    if (!voi) return;
    const w = toWindow(voi, latest.current.tone);
    viewRef.current?.setWindowLevel(w.center, w.width);
  }, [voi]);

  const onDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const picked = viewRef.current?.pickMipPointAt(e.clientX - rect.left, e.clientY - rect.top, rect.width, rect.height, latest.current.point);
    if (picked) onPick(picked);
  };

  return (
    <div style={panel} data-testid="mpr-3d-panel">
      <div ref={hostRef} style={host3d} data-testid="mpr-3d-view" onDoubleClick={onDoubleClick} onContextMenu={(e) => e.preventDefault()} />
      <span style={label}>{t("mpr.view3d.title")}</span>
      {!error && <span style={hint}>{t("mpr.view3d.pickHint")}</span>}
      {error ? (
        <div style={errorBox} data-testid="mpr-3d-error">{error}</div>
      ) : (
        <div style={snaps}>
          {SNAPS.map((s) => (
            <button
              key={s.id}
              style={snapBtn}
              onClick={() => viewRef.current?.snapOrientation(s.kind)}
              data-testid={`mpr-3d-snap-${s.id}`}
            >
              {t(s.labelKey)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

const panel: React.CSSProperties = { position: "relative", minWidth: 0, minHeight: 0, overflow: "hidden" };
const host3d: React.CSSProperties = { position: "absolute", inset: 0, touchAction: "none" };
const label: React.CSSProperties = {
  position: "absolute",
  top: 6,
  left: 8,
  fontSize: 12,
  fontWeight: 600,
  color: "#e6eaee",
  textShadow: "0 0 3px #000",
  pointerEvents: "none",
};
const hint: React.CSSProperties = { ...label, top: "auto", bottom: 6, fontWeight: 400, fontSize: 11, color: "#9aa6b2" };
const snaps: React.CSSProperties = { position: "absolute", top: 4, right: 6, display: "flex", gap: 4 };
const snapBtn: React.CSSProperties = {
  background: "#1b2126",
  color: "#e6eaee",
  border: "1px solid #2c343b",
  borderRadius: 5,
  fontSize: 11,
  padding: "2px 8px",
  cursor: "pointer",
};
const errorBox: React.CSSProperties = {
  position: "absolute",
  inset: 0,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  padding: 16,
  textAlign: "center",
  fontSize: 13,
  color: "#ffd27a",
};
