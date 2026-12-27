/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 仮想内視鏡ウィンドウの断面 1 面（軸位・冠状・矢状）。患者座標（LPS mm）の自前の幾何で描く（`viewer/orthoMpr`）。
 *
 * 操作: 左ドラッグ＝3 面の交点を移す／ホイール＝スライス送り／Ctrl＋ホイール＝ズーム／中ドラッグ＝パン／右ドラッグ＝W/L。
 * 経路（`path`）: 左ダブルクリック＝点を足す（経路の線の上なら、その区間に挟む）／点の左ドラッグ＝面内で動かす（点の深さは保つ）
 * ／点の右ダブルクリック＝消す／ほかの経路の点・線のクリック＝その経路を選択中にする（ダブルクリックは、選択中の経路へ点を足す）。内視鏡（`endo`）: 経路の線をつかんで位置を移す／矢印の先をつかんで視線を回す。
 * 画素 ↔ 患者座標は `mprPaneGeometry` の写像だけを使い、画像と重ね表示は同じ写像で描く。
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { computePanelLayout, renderPanelSlice, type OrthoAxis, type PanelLayout } from "../viewer/orthoMpr";
import type { ToneRender } from "../viewer/toneCurve";
import { relabel, type OrientationScheme } from "../viewer/orientationScheme";
import type { ResliceVolume, Vec3 } from "../viewer/reslice";
import { FLAT_VIEW, GRAB_PX, PATH_NEAR_MM, orientationLetters, pickPathIndex, turnInPlane, viewArrow } from "../viewer3d/endoMprOverlay";
import { DBL_MS, DBL_PX, depthFrom, hitPoint, insertIndex, moveInPlane, nearDepthMm } from "./pathPick";
import { cellToWorld, clampToVolume, fitView, panBy, sliceIndex, sliceStepMm, stepCenter, worldToCell, zoomAt, type PaneView } from "./mprPaneGeometry";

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

/** 選択中でない、表示中の経路（線と小さな点。クリックで選択中にする）。 */
export interface PaneOtherPath {
  id: string;
  color: string;
  points: Vec3[];
  samples: Vec3[];
}

/** 選択中の経路の編集（制御点と、曲線の点列）。 */
export interface PanePath {
  /** 線と点の色（#rrggbb）。 */
  color: string;
  /** 断面に描くか。描かない間は、点も線もつかめない（ダブルクリックで点を足すと、表示に戻る）。 */
  visible: boolean;
  /** ほかの表示中の経路。 */
  others: PaneOtherPath[];
  onActivate: (id: string) => void;
  points: Vec3[];
  /** 選択中の点の番号（複数）。 */
  selected: number[];
  /** 曲線の点列（等間隔。2 点未満のときは空）。 */
  samples: Vec3[];
  onAdd: (p: Vec3, index: number | null) => void;
  onSelect: (index: number) => void;
  onMoveLive: (index: number, p: Vec3) => void;
  /** ドラッグの確定。before はドラッグ前の点列。 */
  onMoveCommit: (before: Vec3[]) => void;
  onDelete: (index: number) => void;
}

/** 内視鏡の今の位置と視線。 */
export interface PaneEndo {
  position: Vec3;
  forward: Vec3;
  lengthMm: number;
  onArcMm: (mm: number) => void;
  onLook: (dir: Vec3) => void;
}

/** 視線の矢印の長さ（px。面内の成分 1 のとき）。 */
const ARROW_PX = 46;

export interface MprPaneProps {
  axis: OrthoAxis;
  label: string;
  vol: ResliceVolume;
  center: Vec3;
  wl: Wl;
  /** 断面の階調（SIGMOID・VOI LUT）。線形は null。 */
  tone?: ToneRender | null;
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
  path?: PanePath;
  endo?: PaneEndo | null;
}

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export function MprPane({ axis, label, vol, center, wl, tone = null, scheme, colors, crosshair, resetKey, onCenter, onWl, overlay, path, endo }: MprPaneProps) {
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

  const latest = useRef({ vol, layout, view, fit, center, wl, onCenter, onWl, path, endo });
  latest.current = { vol, layout, view, fit, center, wl, onCenter, onWl, path, endo };
  /** 直前の、点の上での右ボタンの押下（右ダブルクリックの判定用）。 */
  const rightDown = useRef<{ index: number; x: number; y: number; at: number } | null>(null);
  /** ほかの経路をクリックしたあと、選択中を替えるまでの待ち（ダブルクリックなら取り消す）。 */
  const activateTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(activateTimer.current), []);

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
    const rgba = renderPanelSlice(vol, layout, center, wl, "linear", tone);
    const img = ctx.createImageData(layout.widthPx, layout.heightPx);
    img.data.set(rgba);
    ctx.putImageData(img, 0, 0);
    // center は深さ（depth）だけが画像に効く。面内の移動では作り直さない。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vol, layout, depth, wl.center, wl.width, tone]);

  // 表示先へ、拡大と平行移動を掛けて描く。上の効果と同じ依存を持たせて、画像を作り直した直後（同じコミット）に描く。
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vol, layout, depth, wl.center, wl.width, tone, view, size]);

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
    /** 押している間の移動と、離したとき（確定）を受ける。 */
    const track = (onDrag: (m: PointerEvent) => void, onEnd?: () => void) => {
      const onMove = (m: PointerEvent) => {
        if (m.pointerId === e.pointerId) onDrag(m);
      };
      const onUp = (u: PointerEvent) => {
        if (u.pointerId !== e.pointerId) return;
        if (u.type === "pointerup" && (u.clientX !== start.x || u.clientY !== start.y)) onDrag(u);
        el.removeEventListener("pointermove", onMove);
        el.removeEventListener("pointerup", onUp);
        el.removeEventListener("pointercancel", onUp);
        onEnd?.();
      };
      el.addEventListener("pointermove", onMove);
      el.addEventListener("pointerup", onUp);
      el.addEventListener("pointercancel", onUp);
    };
    const L0 = latest.current;
    const x0 = e.clientX - rect.left;
    const y0 = e.clientY - rect.top;
    const toCell0 = (w: Vec3) => worldToCell(L0.layout, L0.view, w);

    // 内視鏡の視線のハンドル（矢印の先）
    if (button === 0 && L0.endo) {
      const [mx, my] = toCell0(L0.endo.position);
      const [hx, hy] = handleCell(L0.layout, L0.endo.forward, mx, my);
      if (Math.hypot(hx - x0, hy - y0) <= GRAB_PX) {
        track((m) => {
          const L = latest.current;
          if (!L.endo) return;
          const [px, py] = worldToCell(L.layout, L.view, L.endo.position);
          const dir = turnInPlane(L.layout, L.endo.forward, m.clientX - rect.left - px, m.clientY - rect.top - py);
          if (dir) L.endo.onLook(dir);
        });
        return;
      }
    }
    // 経路の点
    const hit = L0.path?.visible ? hitPoint(L0.path.points, toCell0, L0.layout, L0.center, x0, y0, nearDepthMm(sliceStepMm(L0.vol, L0.layout.normal))) : -1;
    if (hit >= 0 && L0.path && button === 0) {
      const before = L0.path.points.map((q) => [q[0], q[1], q[2]] as Vec3);
      const origin = before[hit];
      L0.path.onSelect(hit);
      track(
        (m) => {
          const L = latest.current;
          const toWorld = (cx: number, cy: number) => cellToWorld(L.layout, L.view, L.center, cx, cy);
          L.path?.onMoveLive(hit, clampToVolume(L.vol, moveInPlane(L.layout, toWorld, L.center, origin, m.clientX - rect.left, m.clientY - rect.top)));
        },
        () => latest.current.path?.onMoveCommit(before),
      );
      return;
    }
    if (button === 2) {
      const prev = rightDown.current;
      rightDown.current = null;
      if (hit >= 0 && L0.path) {
        if (prev && prev.index === hit && e.timeStamp - prev.at <= DBL_MS && Math.hypot(e.clientX - prev.x, e.clientY - prev.y) <= DBL_PX) {
          L0.path.onDelete(hit); // 右ダブルクリック。W/L は始めない
          return;
        }
        rightDown.current = { index: hit, x: e.clientX, y: e.clientY, at: e.timeStamp };
      }
    }
    // 経路の線をつかむ → 内視鏡の位置
    if (button === 0 && L0.endo && L0.path?.visible && L0.path.samples.length > 1) {
      const [px, py] = [(x0 - L0.view.tx) / L0.view.scale + 0.5, (y0 - L0.view.ty) / L0.view.scale + 0.5];
      const arcAt = (cx: number, cy: number): number | null => {
        const L = latest.current;
        const smp = L.path?.samples ?? [];
        if (smp.length < 2 || !L.endo) return null;
        const i = pickPathIndex(L.layout, L.center, smp, (cx - L.view.tx) / L.view.scale + 0.5, (cy - L.view.ty) / L.view.scale + 0.5, GRAB_PX / L.view.scale);
        return i === null ? null : (L.endo.lengthMm * i) / (smp.length - 1);
      };
      const first = pickPathIndex(L0.layout, L0.center, L0.path.samples, px, py, GRAB_PX / L0.view.scale);
      if (first !== null && Math.abs(depthFrom(L0.layout, L0.center, L0.path.samples[first])) <= Math.max(1, nearDepthMm(sliceStepMm(L0.vol, L0.layout.normal)))) {
        L0.endo.onArcMm((L0.endo.lengthMm * first) / (L0.path.samples.length - 1));
        track((m) => {
          const mm = arcAt(m.clientX - rect.left, m.clientY - rect.top);
          if (mm !== null) latest.current.endo?.onArcMm(mm);
        });
        return;
      }
    }
    // ほかの経路の点・線 → その経路を選択中にする
    if (button === 0 && L0.path) {
      const nearMm = nearDepthMm(sliceStepMm(L0.vol, L0.layout.normal));
      const [px, py] = [(x0 - L0.view.tx) / L0.view.scale + 0.5, (y0 - L0.view.ty) / L0.view.scale + 0.5];
      const other = L0.path.others.find((o) => {
        if (hitPoint(o.points, toCell0, L0.layout, L0.center, x0, y0, nearMm) >= 0) return true;
        const i = o.samples.length > 1 ? pickPathIndex(L0.layout, L0.center, o.samples, px, py, GRAB_PX / L0.view.scale) : null;
        return i !== null && Math.abs(depthFrom(L0.layout, L0.center, o.samples[i])) <= Math.max(1, nearMm);
      });
      if (other) {
        // ダブルクリック（＝選択中の経路へ点を足す。分岐の起点を、ほかの経路の点の上に置ける）でないと分かってから、選択中を替える
        window.clearTimeout(activateTimer.current);
        track(
          () => undefined,
          () => {
            activateTimer.current = window.setTimeout(() => latest.current.path?.onActivate(other.id), DBL_MS);
          },
        );
        return;
      }
    }
    if (button === 0) moveCenter(e.clientX, e.clientY);
    track(apply);
  };

  const onDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const el = cellRef.current;
    const L = latest.current;
    if (!el || !L.path || e.button !== 0) return;
    window.clearTimeout(activateTimer.current);
    const rect = el.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const toCell = (w: Vec3) => worldToCell(L.layout, L.view, w);
    const nearMm = nearDepthMm(sliceStepMm(L.vol, L.layout.normal));
    if (L.path.visible && hitPoint(L.path.points, toCell, L.layout, L.center, x, y, nearMm) >= 0) return; // 今の断面の点の上では足さない
    const p = clampToVolume(L.vol, cellToWorld(L.layout, L.view, L.center, x, y));
    L.path.onAdd(p, L.path.visible ? insertIndex(L.path.points, toCell, L.layout, L.center, x, y, nearMm) : null);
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
      onDoubleClick={onDoubleClick}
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
        {path?.others.map((o) => <OtherPathLayer key={o.id} axis={axis} other={o} layout={layout} center={center} toCell={mapping.toCell} nearMm={nearDepthMm(sliceStepMm(vol, layout.normal))} />)}
        {path?.visible && <PathLayer axis={axis} path={path} layout={layout} center={center} toCell={mapping.toCell} nearMm={nearDepthMm(sliceStepMm(vol, layout.normal))} />}
        {endo && <EndoLayer axis={axis} endo={endo} layout={layout} toCell={mapping.toCell} />}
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

/** 視線の矢印の先（ハンドル）のセルの位置。面に垂直に近いときは、印の少し外に出す。 */
function handleCell(layout: PanelLayout, forward: Vec3, mx: number, my: number): [number, number] {
  const a = viewArrow(layout, forward);
  const m = Math.hypot(a.dx, a.dy);
  if (m >= FLAT_VIEW) return [mx + a.dx * ARROW_PX, my + a.dy * ARROW_PX];
  const [ux, uy] = m > 1e-6 ? [a.dx / m, a.dy / m] : [1, 0];
  return [mx + ux * ARROW_PX * FLAT_VIEW, my + uy * ARROW_PX * FLAT_VIEW];
}

const ENDO_COLOR = "#ff4fd8";

/** 経路の線（断面に近い区間は実線、遠い区間は破線）と制御点（今の断面にある点は塗りつぶし＝つかめる。他は輪だけ）。 */
function PathLayer({ axis, path, layout, center, toCell, nearMm }: { axis: OrthoAxis; path: PanePath; layout: PanelLayout; center: Vec3; toCell: (w: Vec3) => [number, number]; nearMm: number }) {
  const PATH_COLOR = path.color;
  const runs = nearRuns(path.samples, layout, center, toCell);
  return (
    <g data-testid={`ve-path-${axis}`} data-color={PATH_COLOR}>
      {runs
        .filter((r) => r.pts.length > 1)
        .map((r, i) => (
          <polyline key={i} points={r.pts.join(" ")} fill="none" stroke={PATH_COLOR} strokeWidth={r.near ? 2 : 1} strokeDasharray={r.near ? undefined : "4 4"} opacity={r.near ? 0.95 : 0.5} />
        ))}
      {path.points.map((p, i) => {
        const [x, y] = toCell(p);
        const near = Math.abs(depthFrom(layout, center, p)) <= nearMm;
        const sel = path.selected.includes(i);
        return (
          <g key={i}>
            <circle
              cx={x}
              cy={y}
              r={near ? 5 : 3.5}
              fill={near ? PATH_COLOR : "none"}
              stroke={sel ? "#fff" : PATH_COLOR}
              strokeWidth={sel ? 2 : 1.2}
              opacity={near ? 1 : 0.6}
              data-testid={`ve-path-point-${axis}`}
              data-index={i}
              data-near={near ? "1" : "0"}
              data-x={x.toFixed(2)}
              data-y={y.toFixed(2)}
            />
            {(near || sel) && (
              <text x={x + 8} y={y - 6} fontSize={11} fill={sel ? "#fff" : PATH_COLOR} style={{ paintOrder: "stroke" }} stroke="#000" strokeWidth={2}>
                {i + 1}
              </text>
            )}
          </g>
        );
      })}
    </g>
  );
}

/** 曲線の点列を、断面に近い区間と遠い区間に分ける。 */
function nearRuns(samples: Vec3[], layout: PanelLayout, center: Vec3, toCell: (w: Vec3) => [number, number]): { near: boolean; pts: string[] }[] {
  const runs: { near: boolean; pts: string[] }[] = [];
  for (const p of samples) {
    const near = Math.abs(depthFrom(layout, center, p)) <= PATH_NEAR_MM;
    const [x, y] = toCell(p);
    const str = `${x.toFixed(1)},${y.toFixed(1)}`;
    const last = runs[runs.length - 1];
    if (last && last.near === near) last.pts.push(str);
    else {
      if (last) last.pts.push(str);
      runs.push({ near, pts: [str] });
    }
  }
  return runs;
}

/** 選択中でない経路: 細い線と小さな点（今の断面にある点は塗りつぶし）。 */
function OtherPathLayer({ axis, other, layout, center, toCell, nearMm }: { axis: OrthoAxis; other: PaneOtherPath; layout: PanelLayout; center: Vec3; toCell: (w: Vec3) => [number, number]; nearMm: number }) {
  return (
    <g data-testid={`ve-path-other-${axis}`} data-id={other.id} data-color={other.color} opacity={0.8}>
      {nearRuns(other.samples, layout, center, toCell)
        .filter((r) => r.pts.length > 1)
        .map((r, i) => (
          <polyline key={i} points={r.pts.join(" ")} fill="none" stroke={other.color} strokeWidth={r.near ? 1.5 : 1} strokeDasharray={r.near ? undefined : "4 4"} opacity={r.near ? 0.9 : 0.45} />
        ))}
      {other.points.map((p, i) => {
        const [x, y] = toCell(p);
        const near = Math.abs(depthFrom(layout, center, p)) <= nearMm;
        return <circle key={i} cx={x} cy={y} r={near ? 3.5 : 2.5} fill={near ? other.color : "none"} stroke={other.color} strokeWidth={1} opacity={near ? 1 : 0.6} data-testid={`ve-path-other-point-${axis}`} data-id={other.id} data-near={near ? "1" : "0"} data-x={x.toFixed(2)} data-y={y.toFixed(2)} />;
      })}
    </g>
  );
}

/** 内視鏡の位置の印と、視線の矢印（先がハンドル）。 */
function EndoLayer({ axis, endo, layout, toCell }: { axis: OrthoAxis; endo: PaneEndo; layout: PanelLayout; toCell: (w: Vec3) => [number, number] }) {
  const [mx, my] = toCell(endo.position);
  const [hx, hy] = handleCell(layout, endo.forward, mx, my);
  return (
    <g>
      <line x1={mx} y1={my} x2={hx} y2={hy} stroke={ENDO_COLOR} strokeWidth={2} data-testid={`ve-endo-arrow-${axis}`} />
      <circle cx={mx} cy={my} r={6} fill="none" stroke={ENDO_COLOR} strokeWidth={2} data-testid={`ve-endo-marker-${axis}`} data-x={mx.toFixed(2)} data-y={my.toFixed(2)} />
      <circle cx={hx} cy={hy} r={4} fill={ENDO_COLOR} data-testid={`ve-endo-handle-${axis}`} data-x={hx.toFixed(2)} data-y={hy.toFixed(2)} />
    </g>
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
