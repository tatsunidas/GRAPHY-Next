/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 仮想内視鏡ウィンドウの内視鏡パネル。このウィンドウ専用の 3D 表示（`createVtkVolumeView`）を 1 つ持つ。
 * ヘッダのボタンかダブルクリックで、パネルを最大化・元に戻す。
 */
import { useEffect, useRef, useState } from "react";
import { useI18n } from "../i18n/i18n";
import type { OrientationScheme } from "../viewer/orientationScheme";
import { createVtkVolumeView, isWebGLContextUnavailable, vtkImageDataFromVolume, type VtkVolumeView } from "../viewer/vtkVolumeView";
import type { Wl } from "./MprPane";

export interface EndoPaneProps {
  volumeId: string;
  scheme: OrientationScheme;
  wl: Wl;
  axes: boolean;
  maximized: boolean;
  onToggleMaximize: () => void;
  /** 3D 表示ができた・消えたときに呼ぶ（経路の表示や内視鏡のカメラが使う）。 */
  onView?: (view: VtkVolumeView | null) => void;
}

export function EndoPane({ volumeId, scheme, wl, axes, maximized, onToggleMaximize, onView }: EndoPaneProps) {
  const { t } = useI18n();
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<VtkVolumeView | null>(null);
  const latest = useRef({ wl, axes, onView });
  latest.current = { wl, axes, onView };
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
      view = createVtkVolumeView(host, imageData, { mode: "VR", center: latest.current.wl.center, width: latest.current.wl.width, scheme });
      view.setRotateMode("camera");
      view.setAxesEnabled(latest.current.axes);
      viewRef.current = view;
      observer = new ResizeObserver(() => viewRef.current?.resize());
      observer.observe(host);
      latest.current.onView?.(view);
    } catch (e) {
      setError(t(isWebGLContextUnavailable(e) ? "virtualEndo.endo.webglError" : "virtualEndo.endo.error"));
    }
    return () => {
      latest.current.onView?.(null);
      observer?.disconnect();
      viewRef.current = null;
      view?.destroy();
      host.replaceChildren();
    };
  }, [volumeId, scheme, t]);

  useEffect(() => {
    viewRef.current?.setAxesEnabled(axes);
  }, [axes]);

  return (
    <div style={pane} data-testid="ve-endo-pane" data-maximized={maximized ? "1" : "0"}>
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
        {error && (
          <div style={errorBox} data-testid="ve-endo-error">
            {error}
          </div>
        )}
      </div>
    </div>
  );
}

const pane: React.CSSProperties = { flex: 1, position: "relative", minWidth: 0, minHeight: 0, display: "flex", flexDirection: "column", background: "#000", border: "1px solid #3a444e" };
const header: React.CSSProperties = { display: "flex", alignItems: "center", justifyContent: "space-between", padding: "2px 6px", background: "#12161a", borderBottom: "1px solid #23292f", userSelect: "none" };
const title: React.CSSProperties = { fontSize: 12, fontWeight: 600, color: "#e6eaee" };
const maxBtn: React.CSSProperties = { background: "transparent", border: "1px solid #3a444e", borderRadius: 4, color: "#e6eaee", cursor: "pointer", fontSize: 13, lineHeight: 1, padding: "2px 7px" };
const body: React.CSSProperties = { position: "relative", flex: 1, minHeight: 0 };
const host3d: React.CSSProperties = { position: "absolute", inset: 0, touchAction: "none" };
const errorBox: React.CSSProperties = { position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", padding: 16, color: "#f0b4b4", fontSize: 13, textAlign: "center", background: "rgba(0,0,0,0.7)" };
