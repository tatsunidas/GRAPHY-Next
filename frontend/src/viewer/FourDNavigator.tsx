/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { imageLoader, metaData, utilities as csUtils } from "@cornerstonejs/core";
import { useI18n } from "../i18n/i18n";
import { grayscaleRgba } from "../print/printKeyImages";
import { createLimiter, type ThumbJob } from "../viewer2d/seriesThumbModel";
import { ensureCornerstoneInitialized } from "./cornerstoneSetup";
import { NAVIGATOR_STEPS, navigatorMatrix } from "./navigatorMatrix";
import { getModalityCalibration } from "./pixelCalibration";
import type { SeriesLayout } from "./seriesLayout";
import type { LookupTable } from "./lutTable";
import { ToneBadge } from "./ToneBadge";
import { voiLutDomain } from "./toneCurve";
import { voiLutOf } from "./voiLut";

/** 4D ナビゲータ（行＝時相、列＝スライス）。表示専用。ビューポートは作らず、見えるセルだけ小さな canvas に描く。 */

const CELL = 96;
/** 取得の同時数（画面に見えるセルだけが並ぶ）。 */
const limiter = createLimiter(4);

export interface NavWindow {
  center: number;
  width: number;
}

/** 窓を当て直せるよう、読み込んだ画素と校正を持つ（読み直さない）。 */
interface Loaded {
  kind: "gray" | "color";
  columns: number;
  rows: number;
  pixels?: ArrayLike<number>;
  scale: number;
  offset: number;
  invert: boolean;
  sigmoid: boolean;
  /** 窓が無く VOI LUT だけがある画像の表。利用者が窓を変えるまで当てる。 */
  lut: LookupTable | null;
  win: NavWindow;
}

type NavTone = "sigmoid" | "voilut" | null;

function paintGray(canvas: HTMLCanvasElement, l: Loaded, win: NavWindow, userWindow: boolean) {
  const rgba = grayscaleRgba(l.pixels!, l.columns * l.rows, {
    scale: l.scale,
    offset: l.offset,
    center: win.center,
    width: win.width,
    sigmoid: l.sigmoid,
    lut: userWindow ? null : l.lut,
    invert: l.invert,
  });
  const native = document.createElement("canvas");
  native.width = l.columns;
  native.height = l.rows;
  native.getContext("2d")!.putImageData(new ImageData(rgba, l.columns, l.rows), 0, 0);
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const k = Math.min(canvas.width / l.columns, canvas.height / l.rows);
  const w = l.columns * k;
  const h = l.rows * k;
  ctx.drawImage(native, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
}

function Cell({
  imageId,
  t,
  z,
  win,
  current,
  userWindow,
  onDefaultWindow,
  onPick,
}: {
  imageId: string;
  t: number;
  z: number;
  win: NavWindow | null;
  current: boolean;
  /** 利用者が窓を変えた（VOI LUT は線形になる）。 */
  userWindow: boolean;
  onDefaultWindow: (w: NavWindow, tone: NavTone) => void;
  onPick: (z: number, t: number) => void;
}) {
  const rootRef = useRef<HTMLButtonElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const loadedRef = useRef<Loaded | null>(null);
  const [visible, setVisible] = useState(false);
  const [phase, setPhase] = useState<"wait" | "drawn" | "error">("wait");
  const winRef = useRef(win);
  winRef.current = win;
  const userRef = useRef(userWindow);
  userRef.current = userWindow;

  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const io = new IntersectionObserver((es) => {
      for (const e of es) setVisible(e.isIntersecting);
    });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  // 画面から外れたセルは、読み込んだ画素の参照を手放す（キャッシュから追い出された画素を握り続けない）。
  // canvas の絵は残り、見えたときに読み直して今の窓で塗る。
  useEffect(() => {
    if (visible || phase !== "drawn") return;
    loadedRef.current = null;
    setPhase("wait");
  }, [visible, phase]);

  useEffect(() => {
    if (!visible || phase !== "wait") return;
    let cancelled = false;
    const job: ThumbJob = limiter.enqueue(async () => {
      if (cancelled) return;
      try {
        await ensureCornerstoneInitialized();
        const canvas = canvasRef.current;
        if (cancelled || !canvas) return;
        const image = await imageLoader.loadAndCacheImage(imageId);
        if (cancelled) return;
        if (image.color) {
          await csUtils.loadImageToCanvas({ canvas, imageId, imageAspect: true, useCPURendering: true });
          loadedRef.current = { kind: "color", columns: image.columns, rows: image.rows, scale: 1, offset: 0, invert: false, sigmoid: false, lut: null, win: { center: 0, width: 1 } };
        } else {
          const { scale, offset } = getModalityCalibration(image, imageId, { suv: false });
          const voi = metaData.get("voiLutModule", imageId) as { windowCenter?: unknown; windowWidth?: unknown } | undefined;
          const lut = voi?.windowCenter === undefined || voi?.windowWidth === undefined ? voiLutOf(imageId) : null;
          const domain = lut ? voiLutDomain(lut) : null;
          const own: NavWindow = domain
            ? { center: (domain.lower + domain.upper) / 2, width: domain.upper - domain.lower }
            : { center: Number([image.windowCenter].flat()[0]), width: Number([image.windowWidth].flat()[0]) };
          const l: Loaded = {
            kind: "gray",
            columns: image.columns,
            rows: image.rows,
            pixels: image.getPixelData(),
            scale,
            offset,
            invert: Boolean(image.invert),
            sigmoid: String(image.voiLUTFunction ?? "").toUpperCase() === "SIGMOID",
            lut,
            win: own,
          };
          loadedRef.current = l;
          if (Number.isFinite(own.center) && Number.isFinite(own.width)) onDefaultWindow(own, l.lut ? "voilut" : l.sigmoid ? "sigmoid" : null);
          paintGray(canvas, l, winRef.current ?? own, userRef.current);
        }
        setPhase("drawn");
      } catch {
        if (!cancelled) setPhase("error");
      }
    });
    return () => {
      cancelled = true;
      job.cancel();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, phase, imageId]);

  // 窓を変えたら、読み込み済みの画素を塗り直す（読み直さない）。
  useEffect(() => {
    const l = loadedRef.current;
    const canvas = canvasRef.current;
    if (phase !== "drawn" || !l || l.kind !== "gray" || !canvas || !win) return;
    paintGray(canvas, l, win, userWindow);
  }, [win, userWindow, phase]);

  return (
    <button
      ref={rootRef}
      type="button"
      data-testid="fourd-cell"
      data-t={t}
      data-z={z}
      data-state={phase}
      data-current={current ? "1" : "0"}
      onClick={() => onPick(z, t)}
      style={{ ...cellBtn, outline: current ? "2px solid #FF6900" : "none" }}
      title={`T${t + 1} / Z${z + 1}`}
    >
      <canvas ref={canvasRef} width={CELL} height={CELL} style={{ width: CELL, height: CELL, display: "block" }} />
    </button>
  );
}

export function FourDNavigator({
  layout,
  c,
  curZ,
  curT,
  onCChange,
  onPick,
  onPickRow,
}: {
  layout: SeriesLayout;
  c: number;
  curZ: number;
  curT: number;
  onCChange: (c: number) => void;
  onPick: (z: number, t: number) => void;
  onPickRow: (t: number) => void;
}) {
  const { t: tr } = useI18n();
  const [step, setStep] = useState<number>(1);
  const [win, setWin] = useState<NavWindow | null>(null);
  const m = useMemo(() => navigatorMatrix(layout, c, step), [layout, c, step]);
  const [seriesTone, setSeriesTone] = useState<NavTone>(null);
  const [userWindow, setUserWindow] = useState(false);
  const onDefaultWindow = useRef((w: NavWindow, tone: NavTone) => {
    setWin((cur) => cur ?? w);
    setSeriesTone((cur) => cur ?? tone);
  }).current;
  const shownTone: NavTone = userWindow && seriesTone === "voilut" ? null : seriesTone;
  const num = (v: string): number | null => (v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);

  return (
    <div data-testid="fourd-navigator" style={wrap}>
      <div style={bar}>
        {layout.nC > 1 && (
          <label style={lab}>
            {tr("series.fourd.channel")}
            <select data-testid="fourd-c-select" value={m.c} onChange={(e) => onCChange(Number(e.target.value))}>
              {Array.from({ length: layout.nC }, (_, i) => (
                <option key={i} value={i}>{layout.cLabels?.[i] ?? `${i + 1}`}</option>
              ))}
            </select>
          </label>
        )}
        <label style={lab}>
          {tr("series.fourd.step")}
          <select data-testid="fourd-step-select" value={step} onChange={(e) => setStep(Number(e.target.value))}>
            {NAVIGATOR_STEPS.map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>
        </label>
        <label style={lab}>
          W
          <input data-testid="fourd-ww" type="number" style={numBox} value={win ? win.width : ""} onChange={(e) => { const v = num(e.target.value); if (v !== null && v > 0) { setUserWindow(true); setWin((w) => ({ center: w?.center ?? 0, width: v })); } }} />
        </label>
        <label style={lab}>
          L
          <input data-testid="fourd-wl" type="number" style={numBox} value={win ? win.center : ""} onChange={(e) => { const v = num(e.target.value); if (v !== null) { setUserWindow(true); setWin((w) => ({ width: w?.width ?? 1, center: v })); } }} />
        </label>
        {shownTone && <ToneBadge kind={shownTone} testId="fourd-voi-tone" />}
        <span style={hint}>{tr("series.fourd.hint")}</span>
      </div>
      <div data-testid="fourd-scroll" style={scroll}>
        <div style={{ display: "grid", gridTemplateColumns: `120px repeat(${m.cols.length}, ${CELL}px)`, gap: 4, width: "max-content" }}>
          <div style={{ ...corner }} />
          {m.cols.map((col) => (
            <div key={col.z} style={colHead}>Z{col.z + 1}</div>
          ))}
          {m.rows.map((row, ri) => (
            <RowFragment key={row.t}>
              <button type="button" data-testid="fourd-row-label" data-t={row.t} style={rowHead} onClick={() => onPickRow(row.t)} title={row.label ?? undefined}>
                <span>T{row.t + 1}</span>
                {row.label && <span style={rowSub}>{row.label}</span>}
              </button>
              {m.cells[ri].map((cell) =>
                cell.imageId ? (
                  <Cell key={`${cell.z}:${cell.imageId}`} imageId={cell.imageId} t={cell.t} z={cell.z} win={win} current={cell.t === curT && cell.z === curZ} userWindow={userWindow} onDefaultWindow={onDefaultWindow} onPick={onPick} />
                ) : (
                  <div key={cell.z} data-testid="fourd-cell" data-t={cell.t} data-z={cell.z} data-missing="1" style={missing} title={tr("series.fourd.missing")}>
                    {tr("series.fourd.missing")}
                  </div>
                ),
              )}
            </RowFragment>
          ))}
        </div>
      </div>
    </div>
  );
}

// grid の直接の子として並べるための、要素を作らない束ね。
function RowFragment({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}

const wrap: React.CSSProperties = { display: "flex", flexDirection: "column", gap: 6, minHeight: 0, flex: 1 };
const bar: React.CSSProperties = { display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", fontSize: 12 };
const lab: React.CSSProperties = { display: "inline-flex", alignItems: "center", gap: 4 };
const numBox: React.CSSProperties = { width: 64 };
const hint: React.CSSProperties = { color: "#6b7785" };
const scroll: React.CSSProperties = { overflow: "auto", flex: 1, minHeight: 0, background: "#1b1f24", padding: 6, borderRadius: 4 };
const corner: React.CSSProperties = { position: "sticky", top: 0, left: 0, zIndex: 3, background: "#1b1f24" };
const colHead: React.CSSProperties = { position: "sticky", top: 0, zIndex: 2, background: "#1b1f24", color: "#c8d0d8", fontSize: 11, textAlign: "center" };
const rowHead: React.CSSProperties = {
  position: "sticky", left: 0, zIndex: 1, background: "#2a3038", color: "#e6ebf0", border: "1px solid #3a424c", borderRadius: 4,
  display: "flex", flexDirection: "column", justifyContent: "center", alignItems: "flex-start", padding: "2px 6px", fontSize: 12, cursor: "pointer", height: CELL, overflow: "hidden", textAlign: "left",
};
const rowSub: React.CSSProperties = { fontSize: 10, color: "#9aa5b1", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 108 };
const cellBtn: React.CSSProperties = { padding: 0, border: "1px solid #3a424c", background: "#000", cursor: "pointer", width: CELL, height: CELL };
const missing: React.CSSProperties = {
  width: CELL, height: CELL, boxSizing: "border-box", border: "1px dashed #c0504d", color: "#e08a87", fontSize: 11, display: "flex", alignItems: "center", justifyContent: "center",
  background: "repeating-linear-gradient(45deg, #2a1f1f, #2a1f1f 6px, #3a2626 6px, #3a2626 12px)",
};
