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
 * - プロファイルは常に 1 本の折れ線（自由点）。既定も恒等の折れ線。複数図形の保存済み LUT は、開くときに 1 本の折れ線にする。
 * - 図形（三角・台形など）は「はめ込み型」: 図形の操作中は曲線を変えず（点線の重ね書き）、［はめ込む］で、図形の区間
 *   （Lower〜Upper）の曲線を図形の値で置き換える。はめ込み後も図形は残り、別の図形を選ぶと置き換わる。
 * 図形の計算・直列化は `lutProfile.ts`、保存は `userLutStore.ts`。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fetchLutData, fetchLutNames } from "../api";
import { useI18n } from "../i18n/i18n";
import {
  PRESET_KINDS,
  WHITE_PALETTE,
  colorAt,
  windowCurveLut,
  evalShape,
  fallWidth,
  fitShapeIntoCurve,
  makeShape,
  moveBound,
  newLutId,
  normalizeToPolyline,
  autoCenters,
  centersOf,
  moveCenter,
  paletteFromLut,
  paintInterval,
  setSmooth,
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
  shapeExtent,
  shapeUpper,
  shiftBand,
  splitBand,
  toRelative,
  translateShape,
  type BandPalette,
  type Palette,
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
const PAL_H = 40;
const PAL_Y0 = 13; // 色帯の上端（その上に選択の▼を描く）
const PAL_Y1 = 31; // 色帯の下端（その下に停止点の三角を描く）
const MAX_POINTS = 64;
const HANDLE_R = 5;
const HIT = 9;
const HISTORY_MAX = 50;

type Drag =
  | { kind: "handle"; id: string; before: UserLut } // 折れ線の点
  | { kind: "sh"; id: string } // 図形（はめ込み前）の取っ手。曲線は変えない
  | { kind: "sm"; startX: number; orig: TrapShape } // 図形の平行移動（◆・図形の線）。曲線は変えない
  | { kind: "bound"; index: number; before: UserLut }
  | { kind: "bandmove"; index: number; startX: number; orig: BandPalette; before: UserLut }
  | { kind: "cmove"; index: number; before: UserLut }; // 色の中心（色の点）の移動（中心を直接持つ色）

interface Handle {
  id: string;
  x: number;
  y: number;
  /** この取っ手の縦のドラッグが高さを変える */
  height: boolean;
  /** 中央の移動の取っ手（◆。横のドラッグで図形ごと平行移動） */
  body?: boolean;
}

const toHex = (c: RGB): string => "#" + c.map((v) => v.toString(16).padStart(2, "0")).join("");
const fromHex = (h: string): RGB => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const nice = (v: number): string => (Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(2));

/** 絶対値の LUT に、描いた範囲（エディタの範囲）を持たせる（無い古い LUT は、いまの範囲を作成範囲とする＝従来と同じ見え方）。 */
function withAuthoringRange(l: UserLut, lo: number, hi: number): UserLut {
  return l.axis.mode === "absolute" && !l.range ? { ...l, range: [lo, hi] } : l;
}

/**
 * 矩形（左右の辺が垂直: x0 == x1 かつ x2 == x3。開いていない台形）。矩形は左右の辺を垂直のまま、辺のドラッグで幅を決める
 * （足・肩の取っ手を別々に動かすと辺が斜めになり、矩形でなくなるため、矩形では足・肩の取っ手を出さない）。
 */
export function isRectShape(s: Shape): boolean {
  return s.kind === "trap" && !s.openLeft && !s.openRight && s.x0 === s.x1 && s.x2 === s.x3;
}

/** 選択中の図形の取っ手。台形: 足（x0・x3）と肩（x1・x2）。x1==x2 は 1 つの「山」。中央に移動の取っ手（◆）。自由点: 各点。 */
function handlesOf(s: Shape): Handle[] {
  if (s.kind === "trap" && isRectShape(s)) {
    // 左右の辺（辺の中央の高さ。横のドラッグで辺が垂直のまま動く）・上の中央（縦のドラッグで高さ）・◆（平行移動）
    return [
      { id: "re-l", x: s.x0, y: s.height / 2, height: false },
      { id: "re-r", x: s.x2, y: s.height / 2, height: false },
      { id: "re-top", x: (s.x0 + s.x2) / 2, y: s.height, height: true },
      { id: "body", x: (s.x0 + s.x3) / 2, y: s.height / 2, height: false, body: true },
    ];
  }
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
  // 中央の移動の取っ手。足・肩の取っ手と重なるときはそちらを優先するので、最後に足す
  hs.push({ id: "body", x: (s.x0 + s.x3) / 2, y: s.height / 2, height: false, body: true });
  return hs;
}

/** 台形の 1 つの x を動かす（順序 x0 ≤ x1 ≤ x2 ≤ x3 を保つ）。 */
function moveTrapX(s: TrapShape, id: string, v: number): TrapShape {
  const t = { ...s };
  if (id === "re-l") t.x0 = t.x1 = Math.min(v, t.x2); // 矩形の左の辺: 垂直のまま。右の辺より右へは動かせない（幅 0 で止まる）
  else if (id === "re-r") t.x2 = t.x3 = Math.max(v, t.x1);
  else if (id === "x0") t.x0 = Math.min(v, t.x1);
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
  basePalette,
  defaultWindow,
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
  /** 色の既定（適用中の LUT の色。Grayscale なら黒→白のグラデーション）。省略時は白の 1 帯。リセットにも使う。 */
  basePalette?: Palette;
  /** トーンカーブの初期値（と［リセット］の戻り先）にする、いま表示している窓（校正値）。無ければ恒等。不透明度カーブでは使わない。 */
  defaultWindow?: { lo: number; hi: number } | null;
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
  const [draft, setDraft] = useState<UserLut>(() =>
    withAuthoringRange(
      normalizeToPolyline(
        initial ?? windowCurveLut(t("lutEditor.defaultName"), lo, hi, { mode: "absolute", unit }, basePalette ?? WHITE_PALETTE, mode === "tone" ? defaultWindow : null),
        lo,
        hi,
      ),
      lo,
      hi,
    ),
  );
  const [history, setHistory] = useState<UserLut[]>([]);
  const [tool, setTool] = useState<"curve" | "shape">("curve"); // 既定は折れ線
  const [stamp, setStamp] = useState<TrapShape | null>(null); // はめ込み前の図形（曲線とは独立。draft に入らない）
  const [paint, setPaint] = useState(false); // はめ込みで区間の色も塗る
  const [paintColor, setPaintColor] = useState<RGB>([255, 255, 255]);
  const [paintFull, setPaintFull] = useState(false); // 帯の上限で塗れなかった
  const [selBand, setSelBand] = useState(0); // 選択中の帯の番号
  const [selPt, setSelPt] = useState(0); // 折れ線で選んでいる点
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
  const palDragAt = useRef(0); // 色の点・帯のドラッグを始めた時刻（つかみ直しのダブルクリックで、点を足さないため）

  const [vlo, vhi] = view;
  const vspan = vhi - vlo > 0 ? vhi - vlo : 1;
  const toX = useCallback((v: number) => PAD_L + ((v - vlo) / vspan) * PLOT_W, [vlo, vspan]);
  const fromX = useCallback((px: number) => vlo + ((px - PAD_L) / PLOT_W) * vspan, [vlo, vspan]);
  // 色帯。トーンカーブでは縦（カーブの縦軸と同じ高さ。常に全範囲）、不透明度カーブでは横（見えている範囲）。
  // 帯に沿った位置を u、横切る位置を w とし、描画・当たり判定・操作は向きに依らず (u, w) で書く。
  const vert = mode === "tone";
  const pLo = vert ? lo : vlo;
  const pHi = vert ? hi : vhi;
  const pOff = vert ? 0 : PAD_L;
  const pLen = vert ? PLOT_H : PLOT_W;
  const pSpan = pHi - pLo > 0 ? pHi - pLo : 1;
  const toP = useCallback((v: number) => pOff + ((v - pLo) / pSpan) * pLen, [pOff, pLo, pSpan, pLen]);
  const fromP = useCallback((u: number) => pLo + ((u - pOff) / pLen) * pSpan, [pOff, pLo, pSpan, pLen]);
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
  /** 曲線（自由点 1 本）への編集。 */
  const editCurve = (fn: (s: Shape) => Shape) => edit({ ...draft, shapes: [fn(draft.shapes[0])] });
  /** 図形（はめ込み前）への編集。曲線は変えない。 */
  const editStamp = (fn: (s: TrapShape) => Shape) => setStamp((cur) => (cur ? (fn(cur) as TrapShape) : cur));
  const undo = () => {
    if (history.length === 0) return;
    setDraft(history[history.length - 1]);
    setHistory(history.slice(0, -1));
  };

  const composite = useMemo(() => profilePoints(draft.shapes, lo, hi), [draft.shapes, lo, hi]);
  const stampExtent = useMemo(() => (stamp ? shapeExtent(stamp, lo, hi) : null), [stamp, lo, hi]);
  const stampLine = useMemo(() => (stamp && stampExtent ? profilePoints([stamp], stampExtent[0], stampExtent[1]) : null), [stamp, stampExtent]);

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
    const drawHandle = (h: Handle, selected: boolean, orange: boolean) => {
      ctx.fillStyle = selected ? "#ffffff" : orange ? "#ffe0b0" : "#c8f5de";
      ctx.strokeStyle = orange ? "#b86a00" : "#1f7a4d";
      ctx.lineWidth = selected ? 2 : 1;
      ctx.beginPath();
      if (h.body) {
        // 中央の移動の取っ手は菱形（◆）
        const cx = toX(h.x);
        const cy = toY(h.y);
        ctx.moveTo(cx, cy - 7);
        ctx.lineTo(cx + 7, cy);
        ctx.lineTo(cx, cy + 7);
        ctx.lineTo(cx - 7, cy);
        ctx.closePath();
      } else ctx.arc(toX(h.x), toY(h.y), selected ? HANDLE_R + 2 : HANDLE_R, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    };
    if (tool === "curve") {
      // 折れ線の点
      handlesOf(draft.shapes[0]).forEach((h) => drawHandle(h, h.id === `p${selPt}`, false));
    } else if (stamp && stampExtent && stampLine) {
      // 図形（はめ込み前）: はめ込む区間を薄く塗り、図形を点線で重ねる。曲線（緑）はそのまま
      ctx.fillStyle = "#ffb45422";
      ctx.fillRect(toX(stampExtent[0]), PAD_T, toX(stampExtent[1]) - toX(stampExtent[0]), PLOT_H);
      ctx.setLineDash?.([5, 4]);
      poly(stampLine, "#ffb454", 2);
      ctx.setLineDash?.([]);
      handlesOf(stamp).forEach((h) => drawHandle(h, false, true));
    }
    if (cursor) {
      ctx.strokeStyle = "#ffffff55";
      ctx.beginPath();
      ctx.moveTo(toX(cursor.x), PAD_T);
      ctx.lineTo(toX(cursor.x), PAD_T + PLOT_H);
      ctx.stroke();
    }
  }, [histogram, logScale, composite, tool, stamp, stampExtent, stampLine, selPt, draft.shapes, cursor, toX]);

  useEffect(() => {
    const cv = palRef.current;
    const ctx = cv?.getContext("2d");
    if (!cv || !ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = "#0b0e11";
    ctx.fillRect(0, 0, cv.width, cv.height);
    // 縦: (u, w) → 画面 (x = w, y = PAD_T + PLOT_H − u)。回転だけ（拡大しない）。u = 0 がカーブの縦軸の 0
    if (vert) ctx.setTransform(0, -1, 1, 0, 0, PAD_T + PLOT_H);
    const p = draft.palette;
    const x0 = pOff;
    const x1 = pOff + pLen;
    const edges = [pLo, ...p.bounds, pHi];
    if (p.smooth) {
      // なめらか: 1 画素ずつ、その位置の色（各帯の中心の色の間を線形補間）
      for (let px = x0; px < x1; px++) {
        ctx.fillStyle = toHex(colorAt(p, fromP(px + 0.5), lo, hi));
        ctx.fillRect(px, PAL_Y0, 1, PAL_Y1 - PAL_Y0);
      }
    }
    const centers = centersOf(p, lo, hi);
    for (let i = 0; i < p.colors.length; i++) {
      const a = Math.max(toP(edges[i]), x0);
      const b = Math.min(toP(edges[i + 1]), x1);
      if (b <= a) continue;
      if (!p.smooth) {
        ctx.fillStyle = toHex(p.colors[i]);
        ctx.fillRect(a, PAL_Y0, b - a, PAL_Y1 - PAL_Y0);
      }
      // 帯の枠線（帯の色が背景と同じ（黒など）でも、帯の範囲が見えるように）
      ctx.strokeStyle = "#7d8a97";
      ctx.lineWidth = 1;
      ctx.strokeRect(a + 0.5, PAL_Y0 + 0.5, b - a - 1, PAL_Y1 - PAL_Y0 - 1);
      const cx = (a + b) / 2;
      if (i === selBand) {
        // 選択中: 二重枠（外が白・内が黒）と、上の▼
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 2;
        ctx.strokeRect(a + 1, PAL_Y0 + 1, b - a - 2, PAL_Y1 - PAL_Y0 - 2);
        ctx.strokeStyle = "#000000";
        ctx.lineWidth = 1;
        ctx.strokeRect(a + 3.5, PAL_Y0 + 3.5, b - a - 7, PAL_Y1 - PAL_Y0 - 7);
        ctx.fillStyle = "#ffffff";
        ctx.beginPath();
        ctx.moveTo(cx - 6, 3);
        ctx.lineTo(cx + 6, 3);
        ctx.lineTo(cx, PAL_Y0 - 1);
        ctx.closePath();
        ctx.fill();
      }
      // 帯の中央のつかみ（ドラッグで、幅を保って左右へ動かす）
      const cy = (PAL_Y0 + PAL_Y1) / 2;
      ctx.fillStyle = "#ffffffcc";
      ctx.strokeStyle = "#000000aa";
      ctx.lineWidth = 1;
      for (const dx of i === selBand ? [-4, 0, 4] : [0]) {
        ctx.beginPath();
        ctx.arc(cx + dx, cy, i === selBand ? 2 : 2.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      if (p.smooth) {
        // 色の中心の目印: 帯の色の小さな▲（帯の中心の位置。両端の中心は範囲の端からの中点）
        const mx = toP(centers[i]);
        if (mx >= x0 - 4 && mx <= x1 + 4) {
          ctx.fillStyle = toHex(p.colors[i]);
          // 縁は常に明るい色（色が背景と同じでも、色の中心の目印が見える）。選択中は太いオレンジ
          ctx.strokeStyle = i === selBand ? "#ffb454" : "#e6eaee";
          ctx.lineWidth = i === selBand ? 2 : 1;
          ctx.beginPath();
          ctx.moveTo(mx, PAL_Y1 + 1);
          ctx.lineTo(mx - 5, PAL_H - 1);
          ctx.lineTo(mx + 5, PAL_H - 1);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
        }
      }
    }
    // 境界の線。色の中心を直接持つ色では、境界は表示だけ（中心どうしの中点。つかめない）なので薄く描く
    ctx.fillStyle = "#e6eaee";
    for (const b of p.bounds) {
      const x = toP(b);
      if (x >= x0 && x <= x1) ctx.fillRect(x - 1, PAL_Y0 - 3, 2, PAL_Y1 - PAL_Y0 + 6);
    }
  }, [draft.palette, selBand, vert, pLo, pHi, lo, hi, toP, fromP]);

  // ── ポインタ操作（プロファイル） ──
  const localPos = (e: { clientX: number; clientY: number }, el: HTMLElement | null): [number, number] => {
    const r = el?.getBoundingClientRect();
    return [e.clientX - (r?.left ?? 0), e.clientY - (r?.top ?? 0)];
  };
  /** 取っ手の当たり判定。折れ線の道具では折れ線の点、図形の道具では図形（はめ込み前）の取っ手。 */
  const hitHandle = (px: number, py: number): string | null => {
    const target = tool === "curve" ? draft.shapes[0] : stamp;
    if (!target) return null;
    for (const h of handlesOf(target)) if (Math.hypot(toX(h.x) - px, toY(h.y) - py) <= HIT) return h.id;
    return null;
  };
  /** 矩形の左右の辺の線の近く（辺の x に近く、高さが 0〜height の間）なら、その辺の id。 */
  const rectEdgeAt = (r: TrapShape, px: number, py: number): "re-l" | "re-r" | null => {
    const inY = py >= toY(r.height) - HIT && py <= toY(0) + HIT;
    if (!inY) return null;
    const dl = Math.abs(toX(r.x0) - px);
    const dr = Math.abs(toX(r.x2) - px);
    if (Math.min(dl, dr) > HIT) return null;
    return dl <= dr ? "re-l" : "re-r";
  };
  /** 線（曲線、図形の道具では図形の線）の近くか。 */
  const hitLine = (px: number, py: number, pts: { x: number; y: number }[] | null): boolean => {
    if (!pts) return false;
    for (let k = 1; k < pts.length; k++) {
      if (distToSegment(px, py, toX(pts[k - 1].x), toY(pts[k - 1].y), toX(pts[k].x), toY(pts[k].y)) < HIT) return true;
    }
    return false;
  };
  const clampY = (v: number) => Math.min(1, Math.max(0, v));

  /** 折れ線: (x, y) に点を足す（x 順に並べる）。足した点の番号を返す。上限なら null。 */
  const addPoint = (x: number, y: number): number | null => {
    const s0 = draftRef.current.shapes[0];
    if (!s0 || s0.kind !== "points" || s0.pts.length >= MAX_POINTS) return null;
    let idx = s0.pts.findIndex((q) => q.x > x);
    if (idx < 0) idx = s0.pts.length;
    const pts = [...s0.pts.slice(0, idx), { x, y: clampY(y) }, ...s0.pts.slice(idx)];
    edit({ ...draftRef.current, shapes: [{ ...s0, pts }] });
    return idx;
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button === 2) return;
    const [px, py] = localPos(e, canvasRef.current);
    const capture = () => canvasRef.current?.setPointerCapture?.(e.pointerId);
    const h = hitHandle(px, py);
    if (tool === "shape") {
      // 図形（はめ込み前）の操作。曲線は変えない
      if (!stamp) return;
      // 矩形の辺の線そのもの（高さ 0〜height の間）をつかんでも、辺が動く
      const edge = h === null && isRectShape(stamp) ? rectEdgeAt(stamp, px, py) : null;
      if (h === "body") dragRef.current = { kind: "sm", startX: fromX(px), orig: stamp };
      else if (h !== null) dragRef.current = { kind: "sh", id: h };
      else if (edge) dragRef.current = { kind: "sh", id: edge };
      else if (hitLine(px, py, stampLine)) dragRef.current = { kind: "sm", startX: fromX(px), orig: stamp };
      else return;
      capture();
      return;
    }
    if (h !== null) {
      if (h.startsWith("p")) setSelPt(Number(h.slice(1)));
      dragRef.current = { kind: "handle", id: h, before: draft };
      capture();
      return;
    }
    // 折れ線: 曲線の線上を押すと、その位置に点を足して、そのままドラッグできる
    if (hitLine(px, py, composite)) {
      const x = Math.min(hi, Math.max(lo, fromX(px)));
      const idx = addPoint(x, evalShape(draft.shapes[0], x));
      if (idx !== null) {
        setSelPt(idx);
        dragRef.current = { kind: "handle", id: `p${idx}`, before: draft };
        capture();
      }
    }
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const [px, py] = localPos(e, canvasRef.current);
    const x = fromX(px);
    setCursor({ x, y: profileAt(draft.shapes, x) });
    const d = dragRef.current;
    if (!d) return;
    if (d.kind === "sm") {
      setStamp(translateShape(d.orig, x - d.startX) as TrapShape);
    } else if (d.kind === "sh") {
      setStamp((cur) => {
        if (!cur) return cur;
        const hs = handlesOf(cur).find((q) => q.id === d.id);
        if (!hs) return cur;
        let next: Shape = moveTrapX(cur, d.id, x);
        if (hs.height) next = setShapeHeight(next, clampY(fromY(py)));
        return next as TrapShape;
      });
    } else if (d.kind === "handle") {
      const cur = draftRef.current;
      const s0 = cur.shapes[0];
      if (s0.kind !== "points") return;
      const i = Number(d.id.slice(1));
      const lx = i > 0 ? s0.pts[i - 1].x : -Infinity;
      const rx = i < s0.pts.length - 1 ? s0.pts[i + 1].x : Infinity;
      const next: Shape = { ...s0, pts: s0.pts.map((p, k) => (k === i ? { x: Math.min(rx, Math.max(lx, x)), y: clampY(fromY(py)) } : p)) };
      setDraft({ ...cur, shapes: [next] });
    }
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d) return;
    dragRef.current = null;
    canvasRef.current?.releasePointerCapture?.(e.pointerId);
    if (d.kind === "handle") setHistory((h) => [...h.slice(-(HISTORY_MAX - 1)), d.before]);
  };
  const onDoubleClick = (e: React.MouseEvent) => {
    if (tool !== "curve") return;
    const [px, py] = localPos(e, canvasRef.current);
    if (hitHandle(px, py) !== null) return;
    // 曲線から離れた所のダブルクリック = その位置に点を足す
    if (!hitLine(px, py, composite)) {
      const idx = addPoint(Math.min(hi, Math.max(lo, fromX(px))), fromY(py));
      if (idx !== null) setSelPt(idx);
    }
  };
  const removePoint = (i: number) => {
    const s0 = draft.shapes[0];
    if (!s0 || s0.kind !== "points" || s0.pts.length <= 2 || i < 0 || i >= s0.pts.length) return;
    edit({ ...draft, shapes: [{ ...s0, pts: s0.pts.filter((_, k) => k !== i) }] });
    setSelPt(Math.max(0, Math.min(i, s0.pts.length - 2)));
  };
  const onContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    if (tool !== "curve") return;
    const [px, py] = localPos(e, canvasRef.current);
    const id = hitHandle(px, py);
    if (id !== null && id.startsWith("p")) removePoint(Number(id.slice(1)));
  };

  // ── ポインタ操作（色帯。段・なめらかで共通） ──
  /** 色帯上のイベント位置 → [帯に沿った位置 u, 横切る位置 w]。 */
  const palEvt = (e: { clientX: number; clientY: number }): [number, number] => {
    const [x, y] = localPos(e, palRef.current);
    return vert ? [PAD_T + PLOT_H - y, x] : [x, y];
  };
  const bandAt = (x: number) => {
    const p = draft.palette;
    let i = 0;
    while (i < p.bounds.length && p.bounds[i] <= x) i++;
    return i;
  };
  /** 帯の中央のつかみの横位置（見えている範囲の中央）。見えていなければ null。 */
  const bandCenterPx = (p: BandPalette, i: number): number | null => {
    const edges = [pLo, ...p.bounds, pHi];
    const a = Math.max(toP(edges[i]), pOff);
    const b = Math.min(toP(edges[i + 1]), pOff + pLen);
    return b > a ? (a + b) / 2 : null;
  };
  const onPalDown = (e: React.PointerEvent) => {
    const [px, py] = palEvt(e);
    const p = draft.palette;
    const capture = () => {
      palDragAt.current = Date.now();
      setHistory((h) => [...h.slice(-(HISTORY_MAX - 1)), draft]);
      palRef.current?.setPointerCapture?.(e.pointerId);
    };
    if (p.smooth && py > PAL_Y1) {
      // 色の中心の▲（帯の下の行）をドラッグして、中心だけを動かす（境界は動かない。中心は帯の中に収まる）
      const cs = centersOf(p, lo, hi);
      let best = -1;
      let bd = 9;
      cs.forEach((c, i) => {
        const d = Math.abs(toP(c) - px);
        if (d <= bd) {
          bd = d;
          best = i;
        }
      });
      if (best >= 0) {
        setSelBand(best);
        dragRef.current = { kind: "cmove", index: best, before: draft };
        capture();
        return;
      }
    }
    const bi = p.bounds.findIndex((b) => Math.abs(toP(b) - px) <= 5);
    if (bi >= 0) {
      dragRef.current = { kind: "bound", index: bi, before: draft };
      capture();
      return;
    }
    for (let i = 0; i < p.colors.length; i++) {
      const c = bandCenterPx(p, i);
      if (c !== null && Math.abs(px - c) <= 9) {
        setSelBand(i);
        dragRef.current = { kind: "bandmove", index: i, startX: fromP(px), orig: p, before: draft };
        capture();
        return;
      }
    }
    setSelBand(bandAt(fromP(px)));
  };
  const onPalMove = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d) return;
    const [px] = palEvt(e);
    const cur = draftRef.current;
    if (d.kind === "bound") setDraft({ ...cur, palette: moveBound(cur.palette, d.index, fromP(px), lo, hi) });
    else if (d.kind === "bandmove") setDraft({ ...cur, palette: shiftBand(d.orig, d.index, fromP(px) - d.startX, lo, hi) });
    else if (d.kind === "cmove") setDraft({ ...cur, palette: moveCenter(cur.palette, d.index, fromP(px), lo, hi) });
  };
  const onPalUp = (e: React.PointerEvent) => {
    const k = dragRef.current?.kind;
    if (k === "bound" || k === "bandmove" || k === "cmove") {
      dragRef.current = null;
      palRef.current?.releasePointerCapture?.(e.pointerId);
    }
  };
  const onPalDouble = (e: React.MouseEvent) => {
    const [px] = palEvt(e);
    const x = Math.min(hi, Math.max(lo, fromP(px)));
    const p = draft.palette;
    // 境界をつかみ直すつもりのダブルクリック（ドラッグの直後・境界の上）では、帯を割らない（割ると、動かしたはずが増える）
    if (Date.now() - palDragAt.current < 700) return;
    if (p.bounds.some((b) => Math.abs(toP(b) - px) <= 8)) return;
    const next = splitBand(p, x, lo, hi);
    if (next !== p) {
      edit({ ...draft, palette: next });
      setSelBand(bandAt(x) + 1);
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;
      if ((e.key === "Delete" || e.key === "Backspace") && tool === "curve") {
        e.preventDefault();
        removePoint(selPt);
      } else if ((e.key === "Delete" || e.key === "Backspace") && tool === "shape" && stamp) {
        e.preventDefault();
        setStamp(null);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        undo();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  /** プリセットの図形を出す（いまの図形は置き換わる）。表示中の範囲の中央に置く。曲線は変えない。 */
  const pickShape = (k: PresetKind) => setStamp(makeShape(k, vlo, vhi));
  /** 図形の区間（Lower〜Upper）の曲線を、図形の値で置き換える。図形は残る（動かして別の区間にもはめ込める）。 */
  const applyStamp = () => {
    if (!stamp) return;
    const c = draft.shapes[0];
    if (c.kind !== "points") return;
    let palette = draft.palette;
    if (paint) {
      const [a, b] = shapeExtent(stamp, lo, hi);
      const next = paintInterval(palette, a, b, paintColor, lo, hi);
      setPaintFull(!next);
      if (!next) return; // 曲線だけ変わって色が変わらない、にしない
      palette = next;
      setSelBand(0);
    }
    edit({ ...draft, palette, shapes: [fitShapeIntoCurve(c, stamp, lo, hi)] });
  };
  const setPoint = (i: number, patch: { x?: number; y?: number }) => {
    const s0 = draft.shapes[0];
    if (!s0 || s0.kind !== "points" || i < 0 || i >= s0.pts.length) return;
    const lx = i > 0 ? s0.pts[i - 1].x : -Infinity;
    const rx = i < s0.pts.length - 1 ? s0.pts[i + 1].x : Infinity;
    const pts = s0.pts.map((q, k) =>
      k === i ? { x: patch.x === undefined ? q.x : Math.min(rx, Math.max(lx, patch.x)), y: patch.y === undefined ? q.y : clampY(patch.y) } : q,
    );
    edit({ ...draft, shapes: [{ ...s0, pts }] });
  };
  const reset = () => {
    edit(
      normalizeToPolyline(
        windowCurveLut(draft.name, lo, hi, draft.axis.mode === "absolute" ? draft.axis : { mode: "absolute", unit }, basePalette ?? WHITE_PALETTE, mode === "tone" ? defaultWindow : null),
        lo,
        hi,
      ),
    );
    setSelBand(0);
    setSelPt(0);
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
      edit({ ...draft, palette: paletteFromLut(d, lo, hi) });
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

  const step = span / 200;
  const unitLabel = unit ? ` ${unit}` : "";

  const paletteCanvas = (
    <canvas
      ref={palRef}
      data-testid="lut-editor-palette"
      data-axis={vert ? "vertical" : "horizontal"}
      width={vert ? PAL_H : W}
      height={vert ? H : PAL_H}
      style={{ ...canvasStyle, width: vert ? PAL_H : W, height: vert ? H : PAL_H, cursor: vert ? "row-resize" : "col-resize", flex: "none" }}
      onPointerDown={onPalDown}
      onPointerMove={onPalMove}
      onPointerUp={onPalUp}
      onDoubleClick={onPalDouble}
    />
  );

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
      {vert && (
        <div data-testid="lut-palette-vhint" style={{ ...muted, fontSize: 11 }}>
          {t("lutEditor.paletteVertHint")}
        </div>
      )}
      <div style={{ display: "flex", alignItems: "flex-start", gap: 4 }}>
        {vert && paletteCanvas}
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
      </div>
      <input
        data-testid="lut-pan"
        type="range"
        min={0}
        max={1}
        step={0.001}
        disabled={vhi - vlo >= span}
        value={span - (vhi - vlo) > 0 ? (vlo - lo) / (span - (vhi - vlo)) : 0}
        onChange={(e) => pan(Number(e.target.value))}
        style={{ width: W, marginLeft: vert ? PAL_H + 4 : 0 }}
      />
      {!vert && paletteCanvas}
      <div
        data-testid="lut-editor-readout"
        style={{ ...muted, fontFamily: "ui-monospace, monospace", height: 16, lineHeight: "16px", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}
        title={cursor ? undefined : tool === "shape" ? t("lutEditor.hintShape") : t("lutEditor.hint")}
      >
        {cursor
          ? `${nice(cursor.x)}${unitLabel} → ${mode === "tone" ? t("lutEditor.tone") : t("lutEditor.opacity")} ${cursor.y.toFixed(3)}`
          : tool === "shape" ? t("lutEditor.hintShape") : t("lutEditor.hint")}
      </div>

      {/* 道具: 折れ線（既定。点を直接編集）／図形（はめ込み。図形を調整して、曲線の区間にはめ込む。操作中は曲線を変えない） */}
      <div style={row}>
        <span style={muted}>{t("lutEditor.editMode")}</span>
        <button data-testid="lut-mode-curve" style={tool === "curve" ? btnOn : btn} onClick={() => setTool("curve")}>
          {t("lutEditor.modeCurve")}
        </button>
        <button data-testid="lut-mode-shape" style={tool === "shape" ? btnOn : btn} onClick={() => setTool("shape")}>
          {t("lutEditor.modeShape")}
        </button>
      </div>

      {tool === "curve" ? (
        <div data-testid="lut-curve-panel" style={panelBox}>
          {(() => {
            const s0 = draft.shapes[0];
            const pts = s0.kind === "points" ? s0.pts : [];
            const i = Math.min(selPt, pts.length - 1);
            const q = pts[i];
            return (
              <div style={row}>
                <span style={muted} data-testid="lut-point-count">
                  {t("lutEditor.pointN", { i: i + 1, n: pts.length })}
                </span>
                {q ? (
                  <>
                    <NumField id="point-x" label="x" value={q.x} step={step} onCommit={(v) => setPoint(i, { x: v })} />
                    <NumField id="point-y" label="y" value={q.y} step={0.05} onCommit={(v) => setPoint(i, { y: v })} />
                  </>
                ) : null}
                <button data-testid="lut-point-delete" style={btn} disabled={pts.length <= 2} onClick={() => removePoint(i)}>
                  {t("lutEditor.deletePoint")}
                </button>
                <label style={muted}>
                  <input
                    type="checkbox"
                    data-testid="lut-curve-spline"
                    checked={s0.kind === "points" && !!s0.spline}
                    disabled={pts.length < 3}
                    onChange={(e) => editCurve((q2) => (q2.kind === "points" ? { ...q2, spline: e.target.checked } : q2))}
                  />{" "}
                  {t("lutEditor.spline")}
                </label>
              </div>
            );
          })()}
          <div style={muted}>{t("lutEditor.curveHint")}</div>
        </div>
      ) : (
        <>
          <div style={row}>
            <span style={muted}>{t("lutEditor.addShape")}</span>
            {PRESET_KINDS.map((k) => (
              <button key={k} data-testid={`lut-add-${k}`} style={btn} onClick={() => pickShape(k)}>
                {t(`lutEditor.preset.${k}`)}
              </button>
            ))}
          </div>

          {stamp && stampExtent ? (
            <div data-testid="lut-shape-panel" style={panelBox}>
              <div style={row}>
                <NumField id="level" label="Level" value={shapeLevel(stamp)} step={step} onCommit={(v) => editStamp((q) => setShapeLevel(q, v))} />
                <NumField id="lower" label="Lower" value={shapeLower(stamp)} step={step} onCommit={(v) => editStamp((q) => setShapeLower(q, v))} />
                <NumField id="upper" label="Upper" value={shapeUpper(stamp)} step={step} onCommit={(v) => editStamp((q) => setShapeUpper(q, v))} />
                <NumField id="height" label="Height" value={shapeHeight(stamp)} step={0.05} onCommit={(v) => editStamp((q) => setShapeHeight(q, v))} />
              </div>
              <div style={row}>
                <NumField id="rise" label={t("lutEditor.riseWidth")} value={riseWidth(stamp)} step={step} onCommit={(v) => editStamp((q) => setRiseWidth(q, v))} />
                <NumField id="fall" label={t("lutEditor.fallWidth")} value={fallWidth(stamp)} step={step} onCommit={(v) => editStamp((q) => setFallWidth(q, v))} />
                <select
                  data-testid="lut-shape-edge"
                  value={stamp.edge}
                  style={input}
                  onChange={(e) => editStamp((q) => ({ ...q, edge: e.target.value === "sigmoid" ? "sigmoid" : "linear" }))}
                >
                  <option value="linear">{t("lutEditor.edgeLinear")}</option>
                  <option value="sigmoid">{t("lutEditor.edgeSigmoid")}</option>
                </select>
                <label style={muted}>
                  <input type="checkbox" data-testid="lut-shape-invert" checked={stamp.invert} onChange={(e) => editStamp((q) => ({ ...q, invert: e.target.checked }))} />{" "}
                  {t("lutEditor.invert")}
                </label>
              </div>
              <div style={row}>
                <label style={muted}>
                  <input type="checkbox" data-testid="lut-stamp-paint" checked={paint} onChange={(e) => (setPaint(e.target.checked), setPaintFull(false))} />{" "}
                  {t("lutEditor.stampPaint")}
                </label>
                <input data-testid="lut-stamp-color" type="color" value={toHex(paintColor)} disabled={!paint} onChange={(e) => setPaintColor(fromHex(e.target.value))} />
                {paintFull && (
                  <span style={muted} data-testid="lut-stamp-full">
                    {t("lutEditor.stampFull")}
                  </span>
                )}
              </div>
              <div style={row}>
                <button data-testid="lut-stamp-apply" style={btnOn} onClick={applyStamp}>
                  {t("lutEditor.stampApply")}
                </button>
                <button data-testid="lut-stamp-discard" style={btn} onClick={() => setStamp(null)}>
                  {t("lutEditor.stampDiscard")}
                </button>
                <span style={muted} data-testid="lut-stamp-interval">
                  {t("lutEditor.stampInterval", { from: nice(stampExtent[0]), to: nice(stampExtent[1]) })}
                </span>
              </div>
            </div>
          ) : (
            <div style={muted}>{t("lutEditor.noSelection")}</div>
          )}
        </>
      )}

      {/* 色: 帯（段）／なめらか（各帯の中心に色を置き、中心の間をつなぐ）。選択中の帯を、文字と大きい色見本でも示す */}
      {(() => {
        const p = draft.palette;
        const n = p.colors.length;
        const i = Math.min(selBand, n - 1);
        const cur: RGB = p.colors[i];
        const left = i === 0 ? "−∞" : nice(p.bounds[i - 1]);
        const right = i === n - 1 ? "+∞" : nice(p.bounds[i]);
        const explicit = !!(p.smooth && p.centers); // 色の中心の位置を直接持つ（VR プリセットなど）。［帯として扱う］を出す
        const label = t("lutEditor.bandSelected", { i: i + 1, n, from: left, to: right });
        return (
          <div style={row}>
            <span style={muted}>{t("lutEditor.band")}</span>
            <select data-testid="lut-palette-mode" style={input} value={p.smooth ? "gradient" : "bands"} onChange={(e) => edit({ ...draft, palette: setSmooth(p, e.target.value === "gradient") })}>
              <option value="bands">{t("lutEditor.paletteBands")}</option>
              <option value="gradient">{t("lutEditor.paletteGradient")}</option>
            </select>
            <span data-testid="lut-band-swatch" style={{ display: "inline-block", width: 22, height: 22, borderRadius: 3, border: "2px solid #fff", background: toHex(cur) }} />
            <span data-testid="lut-band-selected" style={{ ...muted, color: "#e0e6f0" }}>
              {label}
            </span>
            <input data-testid="lut-band-color" type="color" value={toHex(cur)} onChange={(e) => edit({ ...draft, palette: setBandColor(p, i, fromHex(e.target.value)) })} />
            <button
              data-testid="lut-band-remove"
              style={btn}
              disabled={n <= 1}
              onClick={() => {
                edit({ ...draft, palette: removeBand(p, i) });
                setSelBand(0);
              }}
            >
              {t("lutEditor.removeBand")}
            </button>
            {explicit && (
              <button data-testid="lut-palette-auto" style={btn} title={t("lutEditor.paletteAutoHint")} onClick={() => edit({ ...draft, palette: autoCenters(p) })}>
                {t("lutEditor.paletteAuto")}
              </button>
            )}
            <select data-testid="lut-palette-from" style={input} value="" onChange={(e) => void fromBuiltin(e.target.value)}>
              <option value="">{t("lutEditor.paletteFrom")}</option>
              {lutNames.map((nm) => (
                <option key={nm} value={nm}>
                  {nm.replace(/_/g, " ")}
                </option>
              ))}
            </select>
            <span style={muted} data-testid="lut-band-count">
              {n}
            </span>
          </div>
        );
      })()}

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
        <button data-testid="lut-save" style={{ ...btnOn }} disabled={draft.name.trim() === ""} onClick={() => void doSave(false)}>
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
        {JSON.stringify({
          shapes: draft.shapes.length,
          bands: draft.palette.colors.length,
          palette: draft.palette.smooth ? "gradient" : "bands",
          bounds: draft.palette.bounds,
          colors: draft.palette.colors,
          centers: draft.palette.centers ?? null,
          paletteAxis: vert ? "vertical" : "horizontal",
          curve: tool === "curve",
          tool,
          stamp: !!stamp,
          points: draft.shapes[0]?.kind === "points" ? draft.shapes[0].pts.length : 0,
          selPt,
          selBand,
          colorAtLo: colorAt(draft.palette, lo, lo, hi),
        })}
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
const btnOn: React.CSSProperties = { padding: "3px 8px", fontSize: 11, borderRadius: 4, border: "1px solid #0b5cad", background: "#0b5cad", color: "#fff", cursor: "pointer" };
const btn: React.CSSProperties = { padding: "3px 8px", fontSize: 11, borderRadius: 4, border: "1px solid #3a4252", background: "#2a3242", color: "#c0cad8", cursor: "pointer" };
const input: React.CSSProperties = { padding: "3px 6px", fontSize: 11, borderRadius: 4, border: "1px solid #3a4252", background: "#10151b", color: "#e0e6f0" };
