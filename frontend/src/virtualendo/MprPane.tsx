/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 仮想内視鏡ウィンドウの断面 1 面（軸位・冠状・矢状）。患者座標（LPS mm）の自前の幾何で描く（`viewer/orthoMpr`）。
 *
 * 操作: 左ドラッグ＝3 面の交点を移す／ホイール＝スライス送り／Ctrl＋ホイール＝ズーム／中ドラッグ＝パン／右ドラッグ＝W/L。
 * 画素 ↔ 患者座標は `mprPaneGeometry` の写像だけを使い、画像と重ね表示は同じ写像で描く。
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { computePanelLayout, renderPanelSlice, type OrthoAxis, type PanelLayout } from "../viewer/orthoMpr";
import { relabel, type OrientationScheme } from "../viewer/orientationScheme";
import type { ResliceVolume, Vec3 } from "../viewer/reslice";
import { orientationLetters } from "../viewer3d/endoMprOverlay";
import { cellToWorld, clampToVolume, fitView, panBy, sliceIndex, stepCenter, worldToCell, zoomAt, type PaneView } from "./mprPaneGeometry";

export interface Wl {
  center: number;
  width: number;
}

/** 重ね表示（経路など）へ渡す、この面の写像。 */
export interface PaneMapping {
  axis: OrthoAxis;
  layout: PanelLayout;
  view: PaneView;
  toCell: (w: Vec3) => [number, number];
  toWorld: (x: number, y: number) => Vec3;
}

export interface MprPaneProps {
  axis: OrthoAxis;
  label: string;
  vol: ResliceVolume;
  center: Vec3;
  wl: Wl;
  scheme: OrientationScheme;
  /** 面ごとの色（枠と十字線）。 */
  colors: Record<OrthoAxis, string>;
  crosshair: boolean;
  /** 値が変わると、ズームとパンを全体表示へ戻す。 */
  resetKey: number;
  onCenter: (p: Vec3) => void;
  onWl: (wl: Wl) => void;
  /** 画像の上に重ねる SVG の中身。 */
  overlay?: (m: PaneMapping) => ReactNode;
}

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export function MprPane({ axis, label, vol, center, wl, scheme, colors, crosshair, resetKey, onCenter, onWl, overlay }: MprPaneProps) {
  const cellRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sliceRef = useRef<HTMLCanvasElement | null>(null);
  const layout = useMemo(() => computePanelLayout(vol, axis), [vol, axis]);
  const [size, setSize] = useState({ w: 0, h: 0 });
  /** 利用者が変えた表示。null は全体表示（大きさが変わったら合わせ直す）。 */
  const [userView, setUserView] = useState<PaneView | null>(null);
  const fit = useMemo(() => fitView(layout, Math.max(1, size.w), Math.max(1, size.h)), [layout, size]);
  const view = userView ?? fit;
  const depth = dot(center, layout.normal);
  const [sliceVersion, setSliceVersion] = useState(0);

  const latest = useRef({ vol, layout, view, fit, center, wl, onCenter, onWl });
  latest.current = { vol, layout, view, fit, center, wl, onCenter, onWl };

  useEffect(() => setUserView(null), [resetKey, layout]);

  useEffect(() => {
    const el = cellRef.current;
    if (!el) return;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // 断面の画像（面の画素の大きさ）。深さ・W/L が変わったときだけ作り直す。
  useEffect(() => {
    const off = sliceRef.current ?? document.createElement("canvas");
    sliceRef.current = off;
    off.width = layout.widthPx;
    off.height = layout.heightPx;
    const ctx = off.getContext("2d");
    if (!ctx) return;
    const rgba = renderPanelSlice(vol, layout, center, wl);
    const img = ctx.createImageData(layout.widthPx, layout.heightPx);
    img.data.set(rgba);
    ctx.putImageData(img, 0, 0);
    setSliceVersion((v) => v + 1);
    // center は深さ（depth）だけが画像に効く。面内の移動では作り直さない。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vol, layout, depth, wl.center, wl.width]);

  // 表示先へ、拡大と平行移動を掛けて描く。
  useEffect(() => {
    const canvas = canvasRef.current;
    const off = sliceRef.current;
    if (!canvas || !off || size.w < 1 || size.h < 1) return;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(size.w * dpr);
    const h = Math.round(size.h * dpr);
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = true;
    ctx.setTransform(view.scale * dpr, 0, 0, view.scale * dpr, view.tx * dpr, view.ty * dpr);
    ctx.drawImage(off, 0, 0);
  }, [sliceVersion, view, size]);

  // ホイール（スライス送り・ズーム）。既定のスクロールを止めるので、passive でないリスナにする。
  useEffect(() => {
    const el = cellRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const L = latest.current;
      if (e.ctrlKey || e.metaKey) {
        const r = el.getBoundingClientRect();
        setUserView(zoomAt(L.view, e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * 0.0015), L.fit.scale));
        return;
      }
      if (e.deltaY === 0) return;
      L.onCenter(stepCenter(L.vol, L.layout, L.center, e.deltaY > 0 ? 1 : -1));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = cellRef.current;
    if (!el || (e.button !== 0 && e.button !== 1 && e.button !== 2)) return;
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    const rect = el.getBoundingClientRect();
    const button = e.button;
    // パンと W/L は、押した時点の値からの差で決める（途中の移動イベントが抜けても、最後の位置で正しい値になる）。
    const start = { x: e.clientX, y: e.clientY, view: latest.current.view, wl: latest.current.wl };
    const moveCenter = (cx: number, cy: number) => {
      const L = latest.current;
      L.onCenter(clampToVolume(L.vol, cellToWorld(L.layout, L.view, L.center, cx - rect.left, cy - rect.top)));
    };
    const apply = (m: PointerEvent) => {
      const dx = m.clientX - start.x;
      const dy = m.clientY - start.y;
      if (button === 0) moveCenter(m.clientX, m.clientY);
      else if (button === 1) setUserView(panBy(start.view, dx, dy));
      else {
        const k = Math.max(0.5, start.wl.width / 400);
        latest.current.onWl({ center: start.wl.center + dy * k, width: Math.max(1, start.wl.width + dx * k) });
      }
    };
    if (button === 0) moveCenter(e.clientX, e.clientY);
    const onMove = (m: PointerEvent) => {
      if (m.pointerId === e.pointerId) apply(m);
    };
    const onUp = (u: PointerEvent) => {
      if (u.pointerId !== e.pointerId) return;
      if (u.type === "pointerup" && (u.clientX !== start.x || u.clientY !== start.y)) apply(u);
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      el.removeEventListener("pointercancel", onUp);
    };
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("pointercancel", onUp);
  };

  const [cx, cy] = worldToCell(layout, view, center);
  const letters = orientationLetters(layout);
  const slice = sliceIndex(vol, layout, center);
  // 十字線: この面の横の線・縦の線が、ほかのどの面にあたるか（法線が colDir に沿う面が横線）。
  const others = (Object.keys(colors) as OrthoAxis[]).filter((a) => a !== axis);
  const lineOf = (a: OrthoAxis) => (Math.abs(dot(computeNormal(a), layout.colDir)) > 0.5 ? "h" : "v");
  const mapping: PaneMapping = {
    axis,
    layout,
    view,
    toCell: (w) => worldToCell(layout, view, w),
    toWorld: (x, y) => cellToWorld(layout, view, center, x, y),
  };

  return (
    <div
      ref={cellRef}
      style={{ ...cell, borderColor: colors[axis] }}
      data-testid={`ve-mpr-${axis}`}
      data-cross-x={cx.toFixed(2)}
      data-cross-y={cy.toFixed(2)}
      data-scale={view.scale.toFixed(4)}
      data-slice={slice.index}
      data-slice-count={slice.count}
      onPointerDown={onPointerDown}
      onContextMenu={(e) => e.preventDefault()}
    >
      <canvas ref={canvasRef} style={canvasStyle} />
      <svg style={svgStyle} width={size.w} height={size.h}>
        {crosshair &&
          others.map((a) =>
            lineOf(a) === "h" ? (
              <line key={a} x1={0} x2={size.w} y1={cy} y2={cy} stroke={colors[a]} strokeWidth={1} opacity={0.75} data-testid={`ve-cross-${axis}-${a}`} />
            ) : (
              <line key={a} y1={0} y2={size.h} x1={cx} x2={cx} stroke={colors[a]} strokeWidth={1} opacity={0.75} data-testid={`ve-cross-${axis}-${a}`} />
            ),
          )}
        {overlay?.(mapping)}
      </svg>
      <span style={{ ...tag, color: colors[axis] }}>{label}</span>
      <span style={sliceTag} data-testid={`ve-slice-${axis}`}>
        {slice.index} / {slice.count}
      </span>
      <span style={{ ...letter, left: 6, top: "50%" }}>{relabel(letters.left, scheme)}</span>
      <span style={{ ...letter, right: 6, top: "50%" }}>{relabel(letters.right, scheme)}</span>
      <span style={{ ...letter, left: "50%", top: 22 }}>{relabel(letters.top, scheme)}</span>
      <span style={{ ...letter, left: "50%", bottom: 6 }}>{relabel(letters.bottom, scheme)}</span>
    </div>
  );
}

/** 面の法線（`orthoMpr` の定義と同じ。患者軸）。 */
function computeNormal(axis: OrthoAxis): Vec3 {
  return axis === "axial" ? [0, 0, 1] : axis === "coronal" ? [0, 1, 0] : [-1, 0, 0];
}

const cell: React.CSSProperties = {
  flex: 1,
  position: "relative",
  minWidth: 0,
  minHeight: 0,
  overflow: "hidden",
  background: "#000",
  border: "1px solid",
  touchAction: "none",
  cursor: "crosshair",
  userSelect: "none",
};
const canvasStyle: React.CSSProperties = { position: "absolute", inset: 0, width: "100%", height: "100%" };
const svgStyle: React.CSSProperties = { position: "absolute", inset: 0, pointerEvents: "none" };
const tag: React.CSSProperties = { position: "absolute", left: 6, top: 4, fontSize: 12, fontWeight: 600, pointerEvents: "none" };
const sliceTag: React.CSSProperties = { position: "absolute", right: 6, top: 4, fontSize: 11, color: "#aab4be", pointerEvents: "none", fontVariantNumeric: "tabular-nums" };
const letter: React.CSSProperties = { position: "absolute", fontSize: 12, color: "#d9a441", pointerEvents: "none", transform: "translate(0, -50%)" };
