/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * LUT の詳細設定エディタ（2D の階調カーブ／3D の不透明度カーブ ＋ 色帯）。2D・3D で共通。
 *
 * - 横軸は適用先の校正輝度の最小〜最大（`range`）。ヒストグラムは呼び出し側が渡す。値の読み出しは呼び出し側が
 *   `pixelCalibration` 経由で行う（ここは校正済みの値だけを扱う）。
 * - 編集中の LUT（draft）は常に絶対値。保存のときだけ、絶対値のまま／相対値（range を 0〜1）を選ぶ。
 * - 変更のたびに `onChange(draft)` を呼ぶ（呼び出し側がライブで反映する）。
 * 図形の計算・直列化は `lutProfile.ts`、保存は `userLutStore.ts`。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fetchLutData, fetchLutNames } from "../api";
import { useI18n } from "../i18n/i18n";
import {
  PRESET_KINDS,
  colorAt,
  defaultLut,
  fallWidth,
  makeShape,
  moveBound,
  newLutId,
  paletteFromLut,
  profileAt,
  profilePoints,
  removeBand,
  riseWidth,
  setBandColor,
  setFallWidth,
  setRiseWidth,
  setShapeHeight,
  setShapeLevel,
  setShapeLower,
  setShapeUpper,
  shapeHeight,
  shapeLevel,
  shapeLower,
  shapeUpper,
  splitBand,
  toRelative,
  translateShape,
  type PresetKind,
  type RGB,
  type Shape,
  type TrapShape,
  type UserLut,
} from "./lutProfile";
import type { LutHistogram } from "./lutContext";
import { saveUserLut } from "./userLutStore";

export type { LutHistogram };

export interface LutEditorRange {
  lo: number;
  hi: number;
  /** 単位（"HU"・"SUV"・"" など）。空なら単位なし。 */
  unit: string;
}

const W = 560;
const H = 220;
const PAD_L = 10;
const PAD_R = 10;
const PAD_T = 10;
const PAD_B = 6;
const PLOT_W = W - PAD_L - PAD_R;
const PLOT_H = H - PAD_T - PAD_B;
const PAL_H = 22;
const HANDLE_R = 5;
const HIT = 9;
const HISTORY_MAX = 50;

type Drag =
  | { kind: "handle"; id: string; before: UserLut }
  | { kind: "move"; startX: number; orig: Shape; before: UserLut }
  | { kind: "bound"; index: number; before: UserLut };

interface Handle {
  id: string;
  x: number;
  y: number;
  /** この取っ手の縦のドラッグが高さを変える */
  height: boolean;
}

const toHex = (c: RGB): string => "#" + c.map((v) => v.toString(16).padStart(2, "0")).join("");
const fromHex = (h: string): RGB => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const nice = (v: number): string => (Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(2));

/** 選択中の図形の取っ手。台形: 足（x0・x3）と肩（x1・x2）。x1==x2 は 1 つの「山」。自由点: 各点。 */
function handlesOf(s: Shape): Handle[] {
  if (s.kind === "points") return s.pts.map((p, i) => ({ id: `p${i}`, x: p.x, y: p.y, height: false }));
  const hs: Handle[] = [];
  const foot = s.invert ? s.height : 0;
  const top = s.invert ? 0 : s.height;
  if (!s.openLeft) hs.push({ id: "x0", x: s.x0, y: foot, height: s.invert });
  if (!s.openRight) hs.push({ id: "x3", x: s.x3, y: foot, height: s.invert });
  if (!s.openLeft && !s.openRight && s.x1 === s.x2) hs.push({ id: "peak", x: s.x1, y: top, height: !s.invert });
  else {
    if (!s.openLeft) hs.push({ id: "x1", x: s.x1, y: top, height: !s.invert });
    if (!s.openRight) hs.push({ id: "x2", x: s.x2, y: top, height: !s.invert });
  }
  return hs;
}

/** 台形の 1 つの x を動かす（順序 x0 ≤ x1 ≤ x2 ≤ x3 を保つ）。 */
function moveTrapX(s: TrapShape, id: string, v: number): TrapShape {
  const t = { ...s };
  if (id === "x0") t.x0 = Math.min(v, t.x1);
  else if (id === "x3") t.x3 = Math.max(v, t.x2);
  else if (id === "x1") {
    t.x1 = Math.min(Math.max(v, t.x0), t.x2);
    if (t.openRight) t.x2 = t.x3 = t.x1;
  } else if (id === "x2") {
    t.x2 = Math.max(Math.min(v, t.x3), t.x1);
    if (t.openLeft) t.x0 = t.x1 = t.x2;
  } else if (id === "peak") {
    t.x1 = t.x2 = Math.min(Math.max(v, t.x0), t.x3);
  }
  return t;
}

function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

export function LutProfileEditor({
  mode,
  range,
  histogram,
  initial,
  defaultAxis,
  applyOnOpen = true,
  onChange,
  onSaved,
}: {
  /** tone = 2D の階調カーブ、opacity = 3D の不透明度カーブ（表記だけが変わる）。 */
  mode: "tone" | "opacity";
  range: LutEditorRange;
  histogram: LutHistogram | null;
  /** 開いた時点の LUT（絶対値）。無ければ恒等の階調＋白の 1 帯。 */
  initial?: UserLut;
  /** 保存時の既定の軸。省略時は、単位があれば絶対値、無ければ相対値。 */
  defaultAxis?: "absolute" | "relative";
  /** false なら、開いただけでは onChange を呼ばない（2D: 開いただけで画像の見え方を変えない）。 */
  applyOnOpen?: boolean;
  onChange: (lut: UserLut) => void;
  onSaved?: (lut: UserLut) => void;
}) {
  const { t } = useI18n();
  const { lo, hi, unit } = range;
  const span = hi - lo > 0 ? hi - lo : 1;
  const [draft, setDraft] = useState<UserLut>(
    () => initial ?? defaultLut(t("lutEditor.defaultName"), lo, hi, { mode: "absolute", unit }),
  );
  const [history, setHistory] = useState<UserLut[]>([]);
  const [sel, setSel] = useState<number | null>(null);
  const [selBand, setSelBand] = useState(0);
  const [view, setView] = useState<[number, number]>([lo, hi]);
  const [logScale, setLogScale] = useState(true);
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);
  const [saveAxis, setSaveAxis] = useState<"absolute" | "relative">(defaultAxis ?? (unit && unit !== "raw" ? "absolute" : "relative"));
  const [saveMsg, setSaveMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [lutNames, setLutNames] = useState<string[]>([]);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const palRef = useRef<HTMLCanvasElement>(null);
  const dragRef = useRef<Drag | null>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;

  const [vlo, vhi] = view;
  const vspan = vhi - vlo > 0 ? vhi - vlo : 1;
  const toX = useCallback((v: number) => PAD_L + ((v - vlo) / vspan) * PLOT_W, [vlo, vspan]);
  const fromX = useCallback((px: number) => vlo + ((px - PAD_L) / PLOT_W) * vspan, [vlo, vspan]);
  const toY = (o: number) => PAD_T + (1 - o) * PLOT_H;
  const fromY = (py: number) => 1 - (py - PAD_T) / PLOT_H;

  useEffect(() => {
    fetchLutNames().then(setLutNames).catch(() => setLutNames([]));
  }, []);

  // 変更を通知（初回の描画でも 1 回呼ぶ。呼び出し側は「開いた時点の LUT を反映」として扱える）
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const firstRef = useRef(true);
  useEffect(() => {
    if (firstRef.current) {
      firstRef.current = false;
      if (!applyOnOpen) return;
    }
    onChangeRef.current(draft);
  }, [draft, applyOnOpen]);

  const edit = useCallback((next: UserLut, pushHistory = true) => {
    if (pushHistory) setHistory((h) => [...h.slice(-(HISTORY_MAX - 1)), draftRef.current]);
    setDraft(next);
  }, []);
  const editShapes = (fn: (s: Shape) => Shape, i = sel) => {
    if (i === null) return;
    edit({ ...draft, shapes: draft.shapes.map((s, k) => (k === i ? fn(s) : s)) });
  };
  const undo = () => {
    if (history.length === 0) return;
    setDraft(history[history.length - 1]);
    setHistory(history.slice(0, -1));
  };

  const curveCache = useMemo(() => draft.shapes.map((s) => profilePoints([s], lo, hi)), [draft.shapes, lo, hi]);
  const composite = useMemo(() => profilePoints(draft.shapes, lo, hi), [draft.shapes, lo, hi]);

  // ── 描画 ──
  useEffect(() => {
    const cv = canvasRef.current;
    const ctx = cv?.getContext("2d");
    if (!cv || !ctx) return;
    ctx.fillStyle = "#0b0e11";
    ctx.fillRect(0, 0, W, H);
    if (histogram && histogram.counts.length > 0) {
      const c = histogram.counts;
      const bw = (histogram.max - histogram.min) / c.length || 1;
      const sorted = [...c].sort((a, b) => a - b);
      const cap = Math.max(1, logScale ? sorted[sorted.length - 1] : sorted[Math.max(0, sorted.length - 2)]);
      ctx.fillStyle = "#2a3442";
      for (let i = 0; i < c.length; i++) {
        const v0 = histogram.min + i * bw;
        const x0 = toX(v0);
        const x1 = toX(v0 + bw);
        if (x1 < PAD_L || x0 > PAD_L + PLOT_W) continue;
        const r = logScale ? Math.log1p(c[i]) / Math.log1p(cap) : Math.min(1, c[i] / cap);
        ctx.fillRect(x0, PAD_T + PLOT_H * (1 - r), Math.max(1, x1 - x0), PLOT_H * r);
      }
    }
    ctx.strokeStyle = "#1c2430";
    ctx.lineWidth = 1;
    for (const o of [0, 0.5, 1]) {
      ctx.beginPath();
      ctx.moveTo(PAD_L, toY(o));
      ctx.lineTo(PAD_L + PLOT_W, toY(o));
      ctx.stroke();
    }
    const poly = (pts: { x: number; y: number }[], color: string, w: number) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = w;
      ctx.beginPath();
      pts.forEach((p, i) => (i === 0 ? ctx.moveTo(toX(p.x), toY(p.y)) : ctx.lineTo(toX(p.x), toY(p.y))));
      ctx.stroke();
    };
    poly(composite, "#35d07f", 1.6);
    if (sel !== null && curveCache[sel]) poly(curveCache[sel], "#ffb454", 2);
    if (sel !== null && draft.shapes[sel]) {
      for (const h of handlesOf(draft.shapes[sel])) {
        ctx.fillStyle = "#ffe0b0";
        ctx.strokeStyle = "#b86a00";
        ctx.beginPath();
        ctx.arc(toX(h.x), toY(h.y), HANDLE_R, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }
    if (cursor) {
      ctx.strokeStyle = "#ffffff55";
      ctx.beginPath();
      ctx.moveTo(toX(cursor.x), PAD_T);
      ctx.lineTo(toX(cursor.x), PAD_T + PLOT_H);
      ctx.stroke();
    }
  }, [histogram, logScale, composite, curveCache, sel, draft.shapes, cursor, toX]);

  useEffect(() => {
    const cv = palRef.current;
    const ctx = cv?.getContext("2d");
    if (!cv || !ctx) return;
    ctx.fillStyle = "#0b0e11";
    ctx.fillRect(0, 0, W, PAL_H);
    const p = draft.palette;
    const edges = [vlo, ...p.bounds, vhi];
    for (let i = 0; i < p.colors.length; i++) {
      const a = Math.max(toX(edges[i]), PAD_L);
      const b = Math.min(toX(edges[i + 1]), PAD_L + PLOT_W);
      if (b <= a) continue;
      ctx.fillStyle = toHex(p.colors[i]);
      ctx.fillRect(a, 3, b - a, PAL_H - 6);
      if (i === selBand) {
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 1.5;
        ctx.strokeRect(a + 0.5, 3.5, b - a - 1, PAL_H - 7);
      }
    }
    ctx.fillStyle = "#e6eaee";
    for (const b of p.bounds) {
      const x = toX(b);
      if (x >= PAD_L && x <= PAD_L + PLOT_W) ctx.fillRect(x - 1, 0, 2, PAL_H);
    }
  }, [draft.palette, selBand, vlo, vhi, toX]);

  // ── ポインタ操作（プロファイル） ──
  const localPos = (e: { clientX: number; clientY: number }, el: HTMLElement | null): [number, number] => {
    const r = el?.getBoundingClientRect();
    return [e.clientX - (r?.left ?? 0), e.clientY - (r?.top ?? 0)];
  };
  const hitHandle = (px: number, py: number): string | null => {
    if (sel === null || !draft.shapes[sel]) return null;
    for (const h of handlesOf(draft.shapes[sel])) if (Math.hypot(toX(h.x) - px, toY(h.y) - py) <= HIT) return h.id;
    return null;
  };
  const hitCurve = (px: number, py: number): number | null => {
    let best: number | null = null;
    let bd = HIT;
    curveCache.forEach((pts, i) => {
      for (let k = 1; k < pts.length; k++) {
        const d = distToSegment(px, py, toX(pts[k - 1].x), toY(pts[k - 1].y), toX(pts[k].x), toY(pts[k].y));
        if (d < bd) {
          bd = d;
          best = i;
        }
      }
    });
    return best;
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button === 2) return;
    const [px, py] = localPos(e, canvasRef.current);
    const h = hitHandle(px, py);
    if (h !== null) {
      dragRef.current = { kind: "handle", id: h, before: draft };
      canvasRef.current?.setPointerCapture?.(e.pointerId);
      return;
    }
    const c = hitCurve(px, py);
    if (c !== null) {
      setSel(c);
      dragRef.current = { kind: "move", startX: fromX(px), orig: draft.shapes[c], before: draft };
      canvasRef.current?.setPointerCapture?.(e.pointerId);
    } else setSel(null);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const [px, py] = localPos(e, canvasRef.current);
    const x = fromX(px);
    setCursor({ x, y: profileAt(draft.shapes, x) });
    const d = dragRef.current;
    if (!d || sel === null) return;
    const cur = draftRef.current;
    if (d.kind === "move") {
      const moved = translateShape(d.orig, x - d.startX);
      setDraft({ ...cur, shapes: cur.shapes.map((s, i) => (i === sel ? moved : s)) });
    } else if (d.kind === "handle") {
      const s = cur.shapes[sel];
      const hs = handlesOf(s).find((q) => q.id === d.id);
      if (!hs) return;
      let next: Shape = s;
      if (s.kind === "points") {
        const i = Number(d.id.slice(1));
        const lx = i > 0 ? s.pts[i - 1].x : -Infinity;
        const rx = i < s.pts.length - 1 ? s.pts[i + 1].x : Infinity;
        next = { ...s, pts: s.pts.map((p, k) => (k === i ? { x: Math.min(rx, Math.max(lx, x)), y: Math.min(1, Math.max(0, fromY(py))) } : p)) };
      } else {
        next = moveTrapX(s, d.id, x);
        if (hs.height) {
          const yy = Math.min(1, Math.max(0, fromY(py)));
          next = setShapeHeight(next, yy);
        }
      }
      setDraft({ ...cur, shapes: cur.shapes.map((q, i) => (i === sel ? next : q)) });
    }
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d) return;
    dragRef.current = null;
    canvasRef.current?.releasePointerCapture?.(e.pointerId);
    if (d.kind === "bound") return;
    setHistory((h) => [...h.slice(-(HISTORY_MAX - 1)), d.before]);
  };
  const onDoubleClick = (e: React.MouseEvent) => {
    const [px, py] = localPos(e, canvasRef.current);
    if (hitHandle(px, py) !== null) return;
    const x = Math.min(hi, Math.max(lo, fromX(px)));
    const s = sel !== null ? draft.shapes[sel] : null;
    if (s && s.kind === "points" && hitCurve(px, py) === sel) {
      const pts = [...s.pts, { x, y: Math.min(1, Math.max(0, fromY(py))) }].sort((a, b) => a.x - b.x);
      editShapes(() => ({ ...s, pts }));
      return;
    }
    // 何も無い所のダブルクリック = そこを中心に三角を足す
    const w = span * 0.1;
    const tri: TrapShape = { ...makeShape("triangle", lo, hi), x0: x - w, x1: x, x2: x, x3: x + w };
    edit({ ...draft, shapes: [...draft.shapes, tri] });
    setSel(draft.shapes.length);
  };
  const onContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    const [px, py] = localPos(e, canvasRef.current);
    const s = sel !== null ? draft.shapes[sel] : null;
    const id = hitHandle(px, py);
    if (s && s.kind === "points" && id !== null && s.pts.length > 2) {
      const i = Number(id.slice(1));
      editShapes(() => ({ ...s, pts: s.pts.filter((_, k) => k !== i) }));
    }
  };

  // ── ポインタ操作（色帯） ──
  const bandAt = (x: number) => {
    let i = 0;
    while (i < draft.palette.bounds.length && draft.palette.bounds[i] <= x) i++;
    return i;
  };
  const onPalDown = (e: React.PointerEvent) => {
    const [px] = localPos(e, palRef.current);
    const bi = draft.palette.bounds.findIndex((b) => Math.abs(toX(b) - px) <= 5);
    if (bi >= 0) {
      dragRef.current = { kind: "bound", index: bi, before: draft };
      setHistory((h) => [...h.slice(-(HISTORY_MAX - 1)), draft]);
      palRef.current?.setPointerCapture?.(e.pointerId);
    } else setSelBand(bandAt(fromX(px)));
  };
  const onPalMove = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d || d.kind !== "bound") return;
    const [px] = localPos(e, palRef.current);
    const cur = draftRef.current;
    setDraft({ ...cur, palette: moveBound(cur.palette, d.index, fromX(px)) });
  };
  const onPalUp = (e: React.PointerEvent) => {
    if (dragRef.current?.kind === "bound") {
      dragRef.current = null;
      palRef.current?.releasePointerCapture?.(e.pointerId);
    }
  };
  const onPalDouble = (e: React.MouseEvent) => {
    const [px] = localPos(e, palRef.current);
    const x = Math.min(hi, Math.max(lo, fromX(px)));
    const next = splitBand(draft.palette, x);
    if (next !== draft.palette) {
      edit({ ...draft, palette: next });
      setSelBand(bandAt(x) + 1);
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;
      if ((e.key === "Delete" || e.key === "Backspace") && sel !== null) {
        e.preventDefault();
        removeShape();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        undo();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const removeShape = () => {
    if (sel === null) return;
    edit({ ...draft, shapes: draft.shapes.filter((_, i) => i !== sel) });
    setSel(null);
  };
  const addShape = (k: PresetKind) => {
    // 表示中の範囲（ズームしていればその中）の中央に置く
    const shape = makeShape(k, vlo, vhi);
    edit({ ...draft, shapes: [...draft.shapes, shape] });
    setSel(draft.shapes.length);
  };
  const toPoints = () => {
    if (sel === null) return;
    const pts = curveCache[sel];
    // 点が多すぎると保存の上限に当たるので、同一直線上の点を間引く
    const thin = pts.filter((p, i) => {
      if (i === 0 || i === pts.length - 1) return true;
      const a = pts[i - 1];
      const b = pts[i + 1];
      const slope1 = (p.y - a.y) / (p.x - a.x);
      const slope2 = (b.y - p.y) / (b.x - p.x);
      return Math.abs(slope1 - slope2) > 1e-6;
    });
    editShapes(() => ({ kind: "points", pts: thin.slice(0, 64) }));
  };
  const reset = () => {
    edit(defaultLut(draft.name, lo, hi, draft.axis.mode === "absolute" ? draft.axis : { mode: "absolute", unit }));
    setSel(null);
    setSelBand(0);
  };
  const zoom = (f: number) => {
    const c = (vlo + vhi) / 2;
    const half = Math.max(span * 0.005, ((vhi - vlo) * f) / 2);
    setView([Math.max(lo, c - half), Math.min(hi, c + half)]);
  };
  const pan = (frac: number) => {
    const w = vhi - vlo;
    const start = Math.min(hi - w, Math.max(lo, lo + frac * (span - w)));
    setView([start, start + w]);
  };

  const fromBuiltin = async (name: string) => {
    if (!name) return;
    try {
      const d = await fetchLutData(name);
      edit({ ...draft, palette: paletteFromLut(d, lo, hi, 16) });
      setSelBand(0);
    } catch {
      /* 取得できなければ変えない */
    }
  };

  const doSave = async (asNew: boolean) => {
    const base: UserLut = asNew ? { ...draft, id: newLutId(), rev: 1 } : { ...draft, rev: draft.rev + 1 };
    const out: UserLut = saveAxis === "relative" ? toRelative(base, lo, hi) : { ...base, axis: { mode: "absolute", unit } };
    try {
      await saveUserLut(out);
      setDraft({ ...base, axis: { mode: "absolute", unit } });
      setSaveMsg({ ok: true, text: t("lutEditor.saved") });
      onSaved?.(out);
    } catch (e) {
      setSaveMsg({ ok: false, text: `${t("lutEditor.saveFailed")}: ${e instanceof Error ? e.message : String(e)}` });
    }
  };

  const s = sel !== null ? (draft.shapes[sel] ?? null) : null;
  const step = span / 200;
  const unitLabel = unit ? ` ${unit}` : "";

  return (
    <div data-testid="lut-editor" style={root}>
      <div style={row}>
        <span style={muted}>
          {mode === "tone" ? t("lutEditor.axisTone") : t("lutEditor.axisOpacity")} · {nice(lo)} … {nice(hi)}
          {unitLabel}
        </span>
        <span style={{ flex: 1 }} />
        <label style={muted}>
          <input type="checkbox" data-testid="lut-editor-log" checked={logScale} onChange={(e) => setLogScale(e.target.checked)} />{" "}
          {t("lutEditor.log")}
        </label>
        <button data-testid="lut-zoom-out" style={btn} onClick={() => zoom(2)}>
          −
        </button>
        <button data-testid="lut-zoom-in" style={btn} onClick={() => zoom(0.5)}>
          ＋
        </button>
      </div>
      <canvas
        ref={canvasRef}
        data-testid="lut-editor-canvas"
        width={W}
        height={H}
        style={{ ...canvasStyle, height: H }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={() => setCursor(null)}
        onDoubleClick={onDoubleClick}
        onContextMenu={onContextMenu}
      />
      <input
        data-testid="lut-pan"
        type="range"
        min={0}
        max={1}
        step={0.001}
        disabled={vhi - vlo >= span}
        value={span - (vhi - vlo) > 0 ? (vlo - lo) / (span - (vhi - vlo)) : 0}
        onChange={(e) => pan(Number(e.target.value))}
        style={{ width: W }}
      />
      <canvas
        ref={palRef}
        data-testid="lut-editor-palette"
        width={W}
        height={PAL_H}
        style={{ ...canvasStyle, height: PAL_H, cursor: "col-resize" }}
        onPointerDown={onPalDown}
        onPointerMove={onPalMove}
        onPointerUp={onPalUp}
        onDoubleClick={onPalDouble}
      />
      <div data-testid="lut-editor-readout" style={{ ...muted, fontFamily: "ui-monospace, monospace", minHeight: 16 }}>
        {cursor
          ? `${nice(cursor.x)}${unitLabel} → ${mode === "tone" ? t("lutEditor.tone") : t("lutEditor.opacity")} ${cursor.y.toFixed(3)}`
          : t("lutEditor.hint")}
      </div>

      <div style={row}>
        <span style={muted}>{t("lutEditor.addShape")}</span>
        {PRESET_KINDS.map((k) => (
          <button key={k} data-testid={`lut-add-${k}`} style={btn} onClick={() => addShape(k)}>
            {t(`lutEditor.preset.${k}`)}
          </button>
        ))}
      </div>

      {s ? (
        <div data-testid="lut-shape-panel" style={panelBox}>
          <div style={row}>
            <NumField id="level" label="Level" value={shapeLevel(s)} step={step} onCommit={(v) => editShapes((q) => setShapeLevel(q, v))} />
            <NumField id="lower" label="Lower" value={shapeLower(s)} step={step} onCommit={(v) => editShapes((q) => setShapeLower(q, v))} />
            <NumField id="upper" label="Upper" value={shapeUpper(s)} step={step} onCommit={(v) => editShapes((q) => setShapeUpper(q, v))} />
            <NumField id="height" label="Height" value={shapeHeight(s)} step={0.05} onCommit={(v) => editShapes((q) => setShapeHeight(q, v))} />
          </div>
          <div style={row}>
            <NumField id="rise" label={t("lutEditor.riseWidth")} value={riseWidth(s)} step={step} onCommit={(v) => editShapes((q) => setRiseWidth(q, v))} />
            <NumField id="fall" label={t("lutEditor.fallWidth")} value={fallWidth(s)} step={step} onCommit={(v) => editShapes((q) => setFallWidth(q, v))} />
            {s.kind === "trap" ? (
              <>
                <select
                  data-testid="lut-shape-edge"
                  value={s.edge}
                  style={input}
                  onChange={(e) => editShapes((q) => (q.kind === "trap" ? { ...q, edge: e.target.value === "sigmoid" ? "sigmoid" : "linear" } : q))}
                >
                  <option value="linear">{t("lutEditor.edgeLinear")}</option>
                  <option value="sigmoid">{t("lutEditor.edgeSigmoid")}</option>
                </select>
                <label style={muted}>
                  <input
                    type="checkbox"
                    data-testid="lut-shape-invert"
                    checked={s.invert}
                    onChange={(e) => editShapes((q) => (q.kind === "trap" ? { ...q, invert: e.target.checked } : q))}
                  />{" "}
                  {t("lutEditor.invert")}
                </label>
                <button data-testid="lut-shape-to-points" style={btn} onClick={toPoints}>
                  {t("lutEditor.toPoints")}
                </button>
              </>
            ) : null}
            <button data-testid="lut-shape-delete" style={btn} onClick={removeShape}>
              {t("lutEditor.deleteShape")}
            </button>
          </div>
        </div>
      ) : (
        <div style={muted}>{t("lutEditor.noSelection")}</div>
      )}

      <div style={row}>
        <span style={muted}>{t("lutEditor.band")}</span>
        <input
          data-testid="lut-band-color"
          type="color"
          value={toHex(draft.palette.colors[Math.min(selBand, draft.palette.colors.length - 1)])}
          onChange={(e) => edit({ ...draft, palette: setBandColor(draft.palette, selBand, fromHex(e.target.value)) })}
        />
        <button
          data-testid="lut-band-remove"
          style={btn}
          disabled={draft.palette.colors.length <= 1}
          onClick={() => {
            edit({ ...draft, palette: removeBand(draft.palette, selBand) });
            setSelBand(0);
          }}
        >
          {t("lutEditor.removeBand")}
        </button>
        <select data-testid="lut-palette-from" style={input} value="" onChange={(e) => void fromBuiltin(e.target.value)}>
          <option value="">{t("lutEditor.paletteFrom")}</option>
          {lutNames.map((n) => (
            <option key={n} value={n}>
              {n.replace(/_/g, " ")}
            </option>
          ))}
        </select>
        <span style={muted} data-testid="lut-band-count">
          {draft.palette.colors.length}
        </span>
      </div>

      <div style={{ ...row, borderTop: "1px solid #2c343b", paddingTop: 8 }}>
        <button data-testid="lut-undo" style={btn} disabled={history.length === 0} onClick={undo}>
          {t("lutEditor.undo")}
        </button>
        <button data-testid="lut-reset" style={btn} onClick={reset}>
          {t("lutEditor.reset")}
        </button>
        <span style={{ flex: 1 }} />
        <input
          data-testid="lut-save-name"
          style={{ ...input, width: 130 }}
          value={draft.name}
          maxLength={60}
          placeholder={t("lutEditor.name")}
          onChange={(e) => setDraft({ ...draft, name: e.target.value })}
        />
        <select data-testid="lut-save-axis" style={input} value={saveAxis} onChange={(e) => setSaveAxis(e.target.value === "relative" ? "relative" : "absolute")}>
          <option value="absolute">{unit ? t("lutEditor.axisAbsoluteUnit", { unit }) : t("lutEditor.axisAbsolute")}</option>
          <option value="relative">{t("lutEditor.axisRelative")}</option>
        </select>
        <button data-testid="lut-save" style={{ ...btn, background: "#0b5cad", borderColor: "#0b5cad", color: "#fff" }} disabled={draft.name.trim() === ""} onClick={() => void doSave(false)}>
          {t("lutEditor.save")}
        </button>
        <button data-testid="lut-save-as" style={btn} disabled={draft.name.trim() === ""} onClick={() => void doSave(true)}>
          {t("lutEditor.saveAs")}
        </button>
      </div>
      {saveMsg ? (
        <div data-testid="lut-save-msg" style={{ ...muted, color: saveMsg.ok ? "#6fd08c" : "#ff8a80" }}>
          {saveMsg.text}
        </div>
      ) : null}
      <span hidden data-testid="lut-editor-state">
        {JSON.stringify({ shapes: draft.shapes.length, bands: draft.palette.colors.length, sel, colorAtLo: colorAt(draft.palette, lo) })}
      </span>
    </div>
  );
}

/** 数値欄。Enter か離れたときに確定する（打っている途中の "1." などを壊さない）。 */
function NumField({ id, label, value, step, onCommit }: { id: string; label: string; value: number; step: number; onCommit: (v: number) => void }) {
  const [text, setText] = useState<string | null>(null);
  const shown = text ?? String(Number(value.toPrecision(6)));
  const commit = () => {
    if (text === null) return;
    const v = Number(text);
    setText(null);
    if (text.trim() !== "" && Number.isFinite(v)) onCommit(v);
  };
  return (
    <label style={{ ...muted, display: "flex", alignItems: "center", gap: 4 }}>
      {label}
      <input
        data-testid={`lut-field-${id}`}
        type="number"
        step={step}
        style={{ ...input, width: 78 }}
        value={shown}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
        }}
      />
    </label>
  );
}

// ── styles ────────────────────────────────────────────────────
const root: React.CSSProperties = { display: "flex", flexDirection: "column", gap: 6, color: "#e0e6f0", fontSize: 12 };
const row: React.CSSProperties = { display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" };
const muted: React.CSSProperties = { color: "#8a9bb2", fontSize: 11 };
const canvasStyle: React.CSSProperties = { display: "block", width: W, borderRadius: 4, touchAction: "none", cursor: "crosshair" };
const panelBox: React.CSSProperties = { display: "flex", flexDirection: "column", gap: 6, padding: 6, background: "#161c24", borderRadius: 4, border: "1px solid #2c343b" };
const btn: React.CSSProperties = { padding: "3px 8px", fontSize: 11, borderRadius: 4, border: "1px solid #3a4252", background: "#2a3242", color: "#c0cad8", cursor: "pointer" };
const input: React.CSSProperties = { padding: "3px 6px", fontSize: 11, borderRadius: 4, border: "1px solid #3a4252", background: "#10151b", color: "#e0e6f0" };
