/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 表示中のタイルの画像の上に、仮のマスクと指定を描く層。塗り ROI（labelmap）には触れないので、
 * 確定する前のものが保存・書き出し・自動保存に入ることはない。指定の道具を選んでいる間だけ左ドラッグを受ける
 * （右・中ボタンとホイールは素通し）。
 */
import { Enums, getEnabledElement, metaData } from "@cornerstonejs/core";
import { imageToWorldOnPlane } from "./imageCoords";
import { affineOf, sliceIndexOf, toCanvas, toImage, type AiGrid, type Affine, type StackPlane } from "./aiSegGeometry";

/** 画像の上の図形。座標は画像の連続座標（画素 i の中心が i + 0.5）。 */
export interface OverlayShape {
  kind: "point" | "box" | "path";
  k: number;
  include: boolean;
  points: Array<[number, number]>;
}

export interface OverlayContent {
  /** スライス k の画素ごとの色（RGBA、長さ 列×行×4）。何も描かないなら null。 */
  slice(k: number): Uint8ClampedArray | null;
  shapes(k: number): OverlayShape[];
}

/** 指定の入力。{@code world} は患者座標 mm。 */
export interface OverlayPointer {
  kind: "point" | "box" | "path";
  include: boolean;
  done(shape: OverlayShape, world: Array<[number, number, number]>): void;
}

export type OverlayState = "ok" | "no-viewport" | "grid-mismatch";

export interface MaskOverlay {
  redraw(): void;
  setPointer(p: OverlayPointer | null): void;
  dispose(): void;
}

const ORIGINAL = /^(wadouri|wadors):/;
const COLORS = { include: "#3ddc6a", exclude: "#ff5a4f", box: "#ffd43b" };

/** タイルの Cornerstone の要素。 */
export function tileElement(tileId: string): HTMLDivElement | null {
  const el = document.querySelector(`[data-tile-id="${CSS.escape(tileId)}"] .viewport-element`);
  return (el?.parentElement as HTMLDivElement | null) ?? null;
}

interface ViewportLike {
  getImageIds?(): string[];
  getCurrentImageId?(): string | undefined;
  worldToCanvas(w: [number, number, number]): ArrayLike<number>;
}

export function viewportOfTile(tileId: string): (ViewportLike & { id: string }) | null {
  const el = tileElement(tileId);
  if (!el) return null;
  return (getEnabledElement(el)?.viewport as unknown as (ViewportLike & { id: string }) | undefined) ?? null;
}

export function planeOfImage(imageId: string): StackPlane | null {
  return (metaData.get("imagePlaneModule", imageId) as StackPlane | undefined) ?? null;
}

/** 表示中の画像が格子の何枚目か。合成した画像（厚み付きの投影など）や、格子に合わないものは null。 */
export function sliceOfImage(imageId: string, grid: AiGrid): number | null {
  const plane = ORIGINAL.test(imageId) ? planeOfImage(imageId) : null;
  return plane ? sliceIndexOf(grid, plane) : null;
}

/** 指定の図形を画面の座標で描く。箱は 4 つの角を渡す。 */
export function drawShape(
  ctx: CanvasRenderingContext2D,
  kind: OverlayShape["kind"],
  include: boolean,
  pts: Array<[number, number]>,
): void {
  if (!pts.length) return;
  const color = kind === "box" ? COLORS.box : include ? COLORS.include : COLORS.exclude;
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.setLineDash(kind === "box" && !include ? [5, 4] : []);
  if (kind === "point") {
    const [x, y] = pts[0];
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#000";
    ctx.lineWidth = 1;
    ctx.stroke();
    // 色だけに頼らない（含める = ＋、除く = －）
    ctx.beginPath();
    ctx.moveTo(x - 3, y);
    ctx.lineTo(x + 3, y);
    if (include) {
      ctx.moveTo(x, y - 3);
      ctx.lineTo(x, y + 3);
    }
    ctx.stroke();
    return;
  }
  ctx.beginPath();
  pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  if (kind === "box") ctx.closePath();
  ctx.stroke();
  ctx.setLineDash([]);
}

export function attachMaskOverlay(
  tileId: string,
  grid: AiGrid,
  content: OverlayContent,
  onState: (s: OverlayState) => void = () => {},
): MaskOverlay {
  const [cols, rows] = grid.dims;
  const canvas = document.createElement("canvas");
  canvas.dataset.testid = "ai-overlay";
  Object.assign(canvas.style, { position: "absolute", left: "0", top: "0", width: "100%", height: "100%", pointerEvents: "none", zIndex: "5" });
  const off = document.createElement("canvas");
  off.width = cols;
  off.height = rows;

  let pointer: OverlayPointer | null = null;
  let element: HTMLDivElement | null = null;
  let state: OverlayState | null = null;
  let current: { m: Affine; k: number; imageId: string } | null = null;
  let stroke: Array<[number, number]> | null = null;
  let frame = 0;

  const report = (s: OverlayState) => {
    if (s !== state) onState((state = s));
  };

  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(draw);
  };
  const EVENTS = [Enums.Events.IMAGE_RENDERED, Enums.Events.CAMERA_MODIFIED] as string[];

  function bind(): void {
    const next = tileElement(tileId);
    if (next === element && (!next || canvas.isConnected)) return;
    if (element) EVENTS.forEach((e) => element!.removeEventListener(e, schedule));
    element = next;
    const host = element?.querySelector(".viewport-element");
    if (element && host) {
      host.appendChild(canvas);
      EVENTS.forEach((e) => element!.addEventListener(e, schedule));
      schedule();
    }
  }

  function draw(): void {
    frame = 0;
    current = null;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * dpr)) canvas.width = Math.round(w * dpr);
    if (canvas.height !== Math.round(h * dpr)) canvas.height = Math.round(h * dpr);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const vp = viewportOfTile(tileId);
    const imageId = vp?.getCurrentImageId?.();
    if (!vp || !imageId) return report("no-viewport");
    const plane = planeOfImage(imageId);
    // 位置の情報がまだ読めていない間は待つ（次の描画でもう一度確かめる）
    if (!plane) return;
    const k = sliceOfImage(imageId, grid);
    if (k === null) return report("grid-mismatch");
    report("ok");
    const m = affineOf(plane, cols, rows, (p) => vp.worldToCanvas(p));
    current = { m, k, imageId };
    const rgba = content.slice(k);
    if (rgba) {
      off.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(rgba), cols, rows), 0, 0);
      ctx.setTransform(m.u[0] * dpr, m.u[1] * dpr, m.v[0] * dpr, m.v[1] * dpr, m.o[0] * dpr, m.o[1] * dpr);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(off, 0, 0);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    for (const s of content.shapes(k)) drawImageShape(ctx, m, s);
    if (stroke && pointer) drawImageShape(ctx, m, { kind: pointer.kind, k, include: pointer.include, points: stroke });
  }

  function drawImageShape(ctx: CanvasRenderingContext2D, m: Affine, s: OverlayShape): void {
    let pts = s.points;
    if (s.kind === "box" && pts.length === 2) {
      const [[x0, y0], [x1, y1]] = pts;
      pts = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    }
    drawShape(ctx, s.kind, s.include, pts.map(([x, y]) => toCanvas(m, x, y)));
  }

  function imagePoint(e: MouseEvent): [number, number] | null {
    if (!current) return null;
    const r = canvas.getBoundingClientRect();
    return toImage(current.m, e.clientX - r.left, e.clientY - r.top);
  }
  const inside = ([x, y]: [number, number]) => x >= 0 && y >= 0 && x < cols && y < rows;
  const clamp = ([x, y]: [number, number]): [number, number] => [
    Math.min(cols - 0.5, Math.max(0.5, x)),
    Math.min(rows - 0.5, Math.max(0.5, y)),
  ];

  const onDown = (e: MouseEvent) => {
    if (e.button !== 0 || !pointer || e.shiftKey) return;
    e.preventDefault();
    e.stopPropagation();
    const p = imagePoint(e);
    if (!p || !inside(p) || !current) return;
    stroke = [p];
    const imageId = current.imageId;
    const k = current.k;
    const tool = pointer;
    const move = (ev: MouseEvent) => {
      const q = imagePoint(ev);
      if (!stroke || !q || tool.kind === "point") return;
      stroke = tool.kind === "box" ? [stroke[0], clamp(q)] : [...stroke, clamp(q)];
      schedule();
    };
    const up = () => {
      window.removeEventListener("mousemove", move, true);
      window.removeEventListener("mouseup", up, true);
      const points = stroke;
      stroke = null;
      schedule();
      const plane = planeOfImage(imageId);
      // 指定の途中でスライスを変えた・道具を外したものは送らない
      if (!points || !plane || current?.imageId !== imageId || pointer !== tool) return;
      if (tool.kind === "box") {
        if (points.length < 2 || Math.abs(points[1][0] - points[0][0]) < 1 || Math.abs(points[1][1] - points[0][1]) < 1) return;
      }
      if (tool.kind === "path" && points.length < 2) return;
      tool.done({ kind: tool.kind, k, include: tool.include, points }, points.map((q) => imageToWorldOnPlane(plane, q)));
    };
    window.addEventListener("mousemove", move, true);
    window.addEventListener("mouseup", up, true);
    schedule();
  };
  // cornerstone は要素の mousedown で左ドラッグの道具を始めるので、ここで止める
  canvas.addEventListener("mousedown", onDown);
  canvas.addEventListener("pointerdown", (e) => {
    if (e.button === 0 && pointer && !e.shiftKey) e.stopPropagation();
  });
  canvas.addEventListener("dblclick", (e) => {
    if (pointer) e.stopPropagation();
  });

  // 患者のタブの切替などでタイルが作り直されるので、ときどき付け直す
  const timer = window.setInterval(() => {
    bind();
    schedule();
  }, 500);
  bind();

  return {
    redraw: schedule,
    setPointer(p) {
      pointer = p;
      stroke = null;
      canvas.style.pointerEvents = p ? "auto" : "none";
      canvas.style.cursor = p ? "crosshair" : "";
      schedule();
    },
    dispose() {
      window.clearInterval(timer);
      cancelAnimationFrame(frame);
      if (element) EVENTS.forEach((e) => element!.removeEventListener(e, schedule));
      canvas.remove();
    },
  };
}
