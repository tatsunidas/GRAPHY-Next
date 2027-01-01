/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * MPR の 3 面に、マスクと指定を重ねて描く層。指定の道具を選んでいる間だけ左ドラッグを受ける
 * （右・中ボタンとホイールは素通し）。2D ビューアの層は {@code maskOverlay.ts}。
 */
import { Enums } from "@cornerstonejs/core";
import type { AiGrid } from "./aiSegGeometry";
import { drawShape, type MaskOverlay, type OverlayPointer } from "./maskOverlay";
import {
  distanceToSection, isAlignedSection, paintMaskStacks, paintSection, voxelFromWorld, type MaskStack, type Section, type Vec3,
} from "./mprMaskGeometry";

export interface MprViewportLike {
  canvasToWorld(c: [number, number]): ArrayLike<number>;
  worldToCanvas(w: Vec3): ArrayLike<number>;
}

export interface MprPane {
  element: HTMLDivElement;
  viewport(): MprViewportLike | null;
}

export interface MprLayer {
  grid: AiGrid;
  mask: Uint8Array;
  rgba: readonly number[];
}

export interface MprShape {
  kind: "point" | "box" | "path";
  include: boolean;
  world: Array<[number, number, number]>;
}

export interface MprContent {
  layers(): MprLayer[];
  shapes(): MprShape[];
  /** true の間は何も描かず、指定も受けない（ボリュームレンダリング中など）。 */
  hidden(): boolean;
}

export function sectionOf(vp: MprViewportLike): Section {
  const at = (x: number, y: number) => Array.from(vp.canvasToWorld([x, y])) as Vec3;
  const o = at(0, 0), a = at(100, 0), b = at(0, 100);
  return {
    origin: o,
    du: [0, 1, 2].map((q) => (a[q] - o[q]) / 100) as Vec3,
    dv: [0, 1, 2].map((q) => (b[q] - o[q]) / 100) as Vec3,
  };
}

/**
 * @param onBoxBlocked いま指している面（まだ指していなければ全部の面）が、箱を置けない斜めの断面かを知らせる
 */
export function attachMprMaskOverlay(
  panes: MprPane[],
  grid: AiGrid,
  content: MprContent,
  zIndex: number,
  onBoxBlocked: (blocked: boolean) => void = () => {},
): MaskOverlay {
  let pointer: OverlayPointer | null = null;
  let stroke: { pane: number; points: Array<[number, number]> } | null = null;
  let hovered: number | null = null;
  let blocked: boolean | null = null;
  let frame = 0;
  const EVENTS = [Enums.Events.IMAGE_RENDERED, Enums.Events.CAMERA_MODIFIED] as string[];

  const canvases = panes.map(() => {
    const c = document.createElement("canvas");
    c.dataset.testid = "ai-mpr-overlay";
    Object.assign(c.style, { position: "absolute", left: "0", top: "0", width: "100%", height: "100%", pointerEvents: "none", zIndex: String(zIndex) });
    return c;
  });
  const off = document.createElement("canvas");

  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(draw);
  };
  const aligned = (i: number) => {
    const vp = panes[i].viewport();
    return !!vp && isAlignedSection(grid, sectionOf(vp));
  };
  function reportBlocked(): void {
    const next = hovered !== null ? !aligned(hovered) : panes.every((_, i) => !aligned(i));
    if (next !== blocked) onBoxBlocked((blocked = next));
  }

  function draw(): void {
    frame = 0;
    panes.forEach((pane, i) => {
      const canvas = canvases[i];
      const host = pane.element.querySelector(".viewport-element");
      if (host && canvas.parentElement !== host) host.appendChild(canvas);
      const ctx = canvas.getContext("2d");
      const vp = pane.viewport();
      const w = canvas.clientWidth, h = canvas.clientHeight;
      if (!ctx || !vp || !w || !h) return;
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      ctx.clearRect(0, 0, w, h);
      canvas.dataset.painted = "0";
      if (content.hidden()) return;
      const section = sectionOf(vp);
      let painted = 0;
      for (const layer of content.layers()) {
        const image = new ImageData(w, h);
        const n = paintSection(image.data, w, h, section, layer.grid, layer.mask, layer.rgba);
        if (!n) continue;
        painted += n;
        off.width = w;
        off.height = h;
        off.getContext("2d")!.putImageData(image, 0, 0);
        ctx.drawImage(off, 0, 0);
      }
      canvas.dataset.painted = String(painted);
      // 指定は、この断面の上にあるものだけ描く
      const near = Math.max(...grid.spacing) / 2;
      for (const s of content.shapes()) {
        if (!s.world.every((p) => distanceToSection(section, p) <= near)) continue;
        let pts = s.world.map((p) => Array.from(vp.worldToCanvas(p)) as [number, number]);
        if (s.kind === "box") {
          const [[x0, y0], [x1, y1]] = pts;
          pts = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
        }
        drawShape(ctx, s.kind, s.include, pts);
      }
      if (stroke?.pane === i && pointer) {
        let pts = stroke.points;
        if (pointer.kind === "box" && pts.length === 2) {
          const [[x0, y0], [x1, y1]] = pts;
          pts = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
        }
        drawShape(ctx, pointer.kind, pointer.include, pts);
      }
    });
    reportBlocked();
  }

  const offs: Array<() => void> = [];
  panes.forEach((pane, i) => {
    const canvas = canvases[i];
    EVENTS.forEach((e) => pane.element.addEventListener(e, schedule));
    const enter = () => {
      hovered = i;
      reportBlocked();
    };
    pane.element.addEventListener("mouseenter", enter);
    offs.push(() => {
      EVENTS.forEach((e) => pane.element.removeEventListener(e, schedule));
      pane.element.removeEventListener("mouseenter", enter);
      canvas.remove();
    });
    const local = (e: MouseEvent): [number, number] => {
      const r = canvas.getBoundingClientRect();
      return [e.clientX - r.left, e.clientY - r.top];
    };
    // cornerstone は要素の mousedown で左ドラッグの道具（十字線）を始めるので、ここで止める
    canvas.addEventListener("mousedown", (e) => {
      if (e.button !== 0 || !pointer || e.shiftKey) return;
      e.preventDefault();
      e.stopPropagation();
      const tool = pointer;
      const vp = pane.viewport();
      if (!vp || content.hidden() || (tool.kind === "box" && !aligned(i))) return;
      const section = sectionOf(vp);
      const at = voxelFromWorld(grid);
      const world = ([x, y]: [number, number]) => Array.from(vp.canvasToWorld([x, y])) as Vec3;
      const inside = (p: [number, number]) => at(world(p)).every((v, a) => v >= -0.5 && v <= grid.dims[a] - 0.5);
      const start = local(e);
      if (!inside(start)) return;
      stroke = { pane: i, points: [start] };
      const move = (ev: MouseEvent) => {
        const q = local(ev);
        // 画像の外へ出たぶんは足さない（外を指す指定はサーバーで断られる）
        if (!stroke || tool.kind === "point" || !inside(q)) return;
        stroke = { pane: i, points: tool.kind === "box" ? [stroke.points[0], q] : [...stroke.points, q] };
        schedule();
      };
      const up = () => {
        window.removeEventListener("mousemove", move, true);
        window.removeEventListener("mouseup", up, true);
        const points = stroke?.points;
        stroke = null;
        schedule();
        const now = pane.viewport();
        // 指定の途中で断面を動かした・道具を外したものは送らない
        if (!points || !now || pointer !== tool || distanceToSection(sectionOf(now), section.origin) > 1e-3) return;
        if (tool.kind !== "point" && points.length < 2) return;
        if (tool.kind === "box" && (Math.abs(points[1][0] - points[0][0]) < 2 || Math.abs(points[1][1] - points[0][1]) < 2)) return;
        tool.done({ kind: tool.kind, k: -1, include: tool.include, points: [] }, points.map(world));
      };
      window.addEventListener("mousemove", move, true);
      window.addEventListener("mouseup", up, true);
      schedule();
    });
    canvas.addEventListener("pointerdown", (e) => {
      if (e.button === 0 && pointer && !e.shiftKey) e.stopPropagation();
    });
    canvas.addEventListener("dblclick", (e) => {
      if (pointer) e.stopPropagation();
    });
  });

  // 面の大きさが変わったときも描き直す
  const timer = window.setInterval(schedule, 500);
  schedule();

  return {
    redraw: schedule,
    setPointer(p) {
      pointer = p;
      stroke = null;
      for (const c of canvases) {
        c.style.pointerEvents = p ? "auto" : "none";
        c.style.cursor = p ? "crosshair" : "";
      }
      schedule();
    },
    dispose() {
      window.clearInterval(timer);
      cancelAnimationFrame(frame);
      offs.forEach((f) => f());
    },
  };
}

export interface LabelPane extends MprPane {
  viewport(): (MprViewportLike & { getCamera(): { focalPoint?: ArrayLike<number>; viewPlaneNormal?: ArrayLike<number> } }) | null;
}

/**
 * 表示中の面の断面（焦点面）。{@code canvasToWorld} は面の手前の点を返すことがあるので、焦点の深さへ落とす。
 */
export function focalSection(vp: NonNullable<ReturnType<LabelPane["viewport"]>>): Section {
  const s = sectionOf(vp);
  const { focalPoint: f, viewPlaneNormal: n } = vp.getCamera();
  if (!f || !n) return s;
  const d = (s.origin[0] - f[0]) * n[0] + (s.origin[1] - f[1]) * n[1] + (s.origin[2] - f[2]) * n[2];
  return { ...s, origin: [s.origin[0] - d * n[0], s.origin[1] - d * n[1], s.origin[2] - d * n[2]] };
}

/** 2D の塗りを 3 面に重ねる層（操作は受けない）。面の向き・位置・大きさが変わるたびに描き直す。 */
export function attachMprLabelOverlay(panes: LabelPane[], stacks: () => readonly MaskStack[]): { redraw(): void; dispose(): void } {
  let frame = 0;
  const EVENTS = [Enums.Events.IMAGE_RENDERED, Enums.Events.CAMERA_MODIFIED] as string[];
  const canvases = panes.map(() => {
    const c = document.createElement("canvas");
    c.dataset.testid = "mpr-mask-overlay";
    Object.assign(c.style, { position: "absolute", left: "0", top: "0", width: "100%", height: "100%", pointerEvents: "none", zIndex: "3" });
    return c;
  });
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(draw);
  };
  const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
  function draw(): void {
    frame = 0;
    panes.forEach((pane, i) => {
      const canvas = canvases[i];
      const host = pane.element.querySelector(".viewport-element");
      if (host && canvas.parentElement !== host) host.appendChild(canvas);
      const ctx = canvas.getContext("2d");
      const vp = pane.viewport();
      const w = canvas.clientWidth, h = canvas.clientHeight;
      if (!ctx || !vp || !w || !h) return;
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      ctx.clearRect(0, 0, w, h);
      const list = stacks();
      let painted = 0;
      if (list.length) {
        const image = ctx.createImageData(w, h);
        painted = paintMaskStacks(image.data, w, h, focalSection(vp), list);
        if (painted) ctx.putImageData(image, 0, 0);
      }
      canvas.dataset.painted = String(painted);
    });
  }
  panes.forEach((pane) => {
    EVENTS.forEach((e) => pane.element.addEventListener(e, schedule));
    observer?.observe(pane.element);
  });
  schedule();
  return {
    redraw: schedule,
    dispose() {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      panes.forEach((pane, i) => {
        EVENTS.forEach((e) => pane.element.removeEventListener(e, schedule));
        canvases[i].remove();
      });
    },
  };
}
