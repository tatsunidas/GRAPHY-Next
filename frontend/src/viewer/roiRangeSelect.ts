/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * ROI の範囲選択。画像上を矩形にドラッグして、表示中の画像の ROI・計測のうち**全体が矩形に入るもの**を選ぶ。
 *
 * <p>左ドラッグを占有するためのツール（何もしない）と、実際の操作を受ける DOM のリスナに分かれる。
 * 上流は修飾キーが完全に一致するツールしか呼ばないので、Ctrl＋ドラッグ（追加選択）はツールの callback では受けられない。
 */
import { getEnabledElement } from "@cornerstonejs/core";
import { BaseTool, annotation as csAnnotation } from "@cornerstonejs/tools";
import { getAnnotationNearPoint } from "@cornerstonejs/tools/utilities";
import { isInsideClosedRoi, selectRois } from "./roiInteriorGrab";
import { isRoiLocked } from "./roiLock";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
type Vec2 = [number, number];
type Vec3 = [number, number, number];

export const ROI_RANGE_TOOL_NAME = "GraphyRoiRange";

export class RoiRangeTool extends BaseTool {
  static toolName = ROI_RANGE_TOOL_NAME;

  constructor(props: Any = {}) {
    super(props, { supportedInteractionTypes: ["Mouse"], configuration: {} });
  }
}

/** これ未満の移動はドラッグではなくクリック（px）。 */
const CLICK_SLOP = 3;
const ELLIPSE_SAMPLES = 64;

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export function rectOf(a: Vec2, b: Vec2): Rect {
  return { left: Math.min(a[0], b[0]), top: Math.min(a[1], b[1]), right: Math.max(a[0], b[0]), bottom: Math.max(a[1], b[1]) };
}

/**
 * 注釈の形の外周（画面座標）。円・楕円はハンドルの点だけでは外周を表さないので、点列にする。
 */
export function outlineOnCanvas(ann: Any, toCanvas: (w: Vec3) => Vec2): Vec2[] {
  const name = String(ann?.metadata?.toolName ?? "");
  const handles = ((ann?.data?.handles?.points ?? []) as Vec3[]).map(toCanvas);
  if (name === "CircleROI" && handles.length >= 2) {
    const [c, e] = handles;
    const r = Math.hypot(e[0] - c[0], e[1] - c[1]);
    return [[c[0] - r, c[1]], [c[0] + r, c[1]], [c[0], c[1] - r], [c[0], c[1] + r]];
  }
  if (name === "EllipticalROI" && handles.length >= 4) {
    const [bottom, top, left, right] = handles;
    const cx = (bottom[0] + top[0]) / 2;
    const cy = (bottom[1] + top[1]) / 2;
    const a: Vec2 = [(top[0] - bottom[0]) / 2, (top[1] - bottom[1]) / 2];
    const b: Vec2 = [(right[0] - left[0]) / 2, (right[1] - left[1]) / 2];
    return Array.from({ length: ELLIPSE_SAMPLES }, (_, i): Vec2 => {
      const t = (2 * Math.PI * i) / ELLIPSE_SAMPLES;
      return [cx + a[0] * Math.cos(t) + b[0] * Math.sin(t), cy + a[1] * Math.cos(t) + b[1] * Math.sin(t)];
    });
  }
  const polyline = (ann?.data?.contour?.polyline ?? []) as Vec3[];
  return polyline.length ? polyline.map(toCanvas) : handles;
}

/** 矩形に全体が入る注釈の uid。表示中の画像のもので、非表示・ロック中は除く。 */
export function roisInRect(
  rect: Rect,
  annotations: readonly Any[],
  toCanvas: (w: Vec3) => Vec2,
  displayedImageId: string | undefined,
  isVisible: (uid: string) => boolean = () => true,
  isLocked: (uid: string) => boolean = () => false,
): string[] {
  if (!displayedImageId) return [];
  const out: string[] = [];
  for (const a of annotations) {
    const uid = a?.annotationUID as string | undefined;
    if (!uid || a?.metadata?.referencedImageId !== displayedImageId) continue;
    if (a?.isLocked || isLocked(uid) || a?.isVisible === false || !isVisible(uid)) continue;
    const pts = outlineOnCanvas(a, toCanvas);
    if (pts.length && pts.every(([x, y]) => x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom)) out.push(uid);
  }
  return out;
}

function selectedUids(): string[] {
  try {
    return [...(csAnnotation.selection.getAnnotationsSelected() ?? [])];
  } catch {
    return [];
  }
}

export interface RangeSelectOptions {
  isActive: () => boolean;
  /** ドラッグで 1 件以上を選んだとき。 */
  onSelected: (count: number) => void;
}

/**
 * 範囲選択の操作を element に付ける。`installSelectionGestures`（Ctrl＋クリック・押下時の選択の控え）より後に呼ぶこと。
 * 選択中の ROI を掴んだときは何もせず上流へ流す（まとめて移動）。
 */
export function installRangeSelect(element: HTMLDivElement, opts: RangeSelectOptions): () => void {
  let cancel: (() => void) | null = null;

  const onDown = (e: MouseEvent) => {
    if (e.button !== 0 || !opts.isActive()) return;
    const vp = getEnabledElement(element)?.viewport as Any;
    const canvas = vp?.canvas as HTMLCanvasElement | undefined;
    if (!vp || !canvas) return;
    const box = canvas.getBoundingClientRect();
    const local = (x: number, y: number): Vec2 => [x - box.left, y - box.top];
    const start = local(e.clientX, e.clientY);
    const toCanvas = (w: Vec3) => vp.worldToCanvas(w) as Vec2;
    const add = e.ctrlKey || e.metaKey;

    let onLine: Any = null;
    try {
      onLine = getAnnotationNearPoint(element, start as Any, 6);
    } catch {
      onLine = null;
    }
    const selected = new Set(selectedUids());
    if (!add) {
      const imageId = vp.getCurrentImageId?.();
      const insideSelected = ((csAnnotation.state as Any).getAllAnnotations?.() ?? []).some(
        (a: Any) => selected.has(a?.annotationUID) && a?.metadata?.referencedImageId === imageId && !a?.isLocked && a?.isVisible !== false && isInsideClosedRoi(a, toCanvas as Any, start),
      );
      if ((onLine && selected.has(onLine.annotationUID)) || insideSelected) return;
    }

    e.stopImmediatePropagation();
    e.preventDefault();
    cancel?.();

    const frame = document.createElement("div");
    frame.setAttribute("data-testid", "roi-range-frame");
    frame.style.cssText = "position:fixed;z-index:50;pointer-events:none;border:1px dashed #ff6900;background:rgba(255,105,0,0.08);";
    let end = start;
    let dragged = false;
    const draw = () => {
      const r = rectOf(start, end);
      frame.style.left = `${box.left + r.left}px`;
      frame.style.top = `${box.top + r.top}px`;
      frame.style.width = `${r.right - r.left}px`;
      frame.style.height = `${r.bottom - r.top}px`;
    };
    const onMove = (m: MouseEvent) => {
      end = local(m.clientX, m.clientY);
      if (!dragged && Math.hypot(end[0] - start[0], end[1] - start[1]) < CLICK_SLOP) return;
      dragged = true;
      if (!frame.isConnected) document.body.appendChild(frame);
      draw();
    };
    const stop = () => {
      window.removeEventListener("mousemove", onMove, true);
      window.removeEventListener("mouseup", onUp, true);
      window.removeEventListener("keydown", onKey, true);
      frame.remove();
      cancel = null;
    };
    const onUp = (u: MouseEvent) => {
      if (u.button !== 0) return;
      onMove(u);
      stop();
      if (!dragged) {
        // クリック: 線の上ならその 1 つを選ぶ。何も無ければ解除（Ctrl 併用では保つ）。
        if (!add) selectRois(onLine ? [onLine.annotationUID] : []);
        return;
      }
      const hits = roisInRect(
        rectOf(start, end),
        (csAnnotation.state as Any).getAllAnnotations?.() ?? [],
        toCanvas,
        vp.getCurrentImageId?.(),
        (uid) => csAnnotation.visibility.isAnnotationVisible(uid) ?? true,
        isRoiLocked,
      );
      selectRois(add ? [...new Set([...selected, ...hits])] : hits);
      if (hits.length) opts.onSelected(hits.length);
    };
    const onKey = (k: KeyboardEvent) => {
      if (k.key === "Escape") stop();
    };
    window.addEventListener("mousemove", onMove, true);
    window.addEventListener("mouseup", onUp, true);
    window.addEventListener("keydown", onKey, true);
    cancel = stop;
  };

  element.addEventListener("mousedown", onDown, true);
  return () => {
    cancel?.();
    element.removeEventListener("mousedown", onDown, true);
  };
}
