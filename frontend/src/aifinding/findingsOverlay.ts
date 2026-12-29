/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 選んだ所見の場所（点・箱・領域）を、そのシリーズを開いているタイルに重ねて描く。所見のある画像を表示している間だけ出す。
 * 画素にも ROI にも触れず、操作は受けない。
 */
import { Enums } from "@cornerstonejs/core";
import { planeOfImage, tileElement, viewportOfTile } from "../viewer/maskOverlay";
import { resolveImageId, sopIndex } from "../viewer/roiRestore";

export interface OverlayFinding {
  shape: "point" | "box" | "region";
  points: Array<[number, number, number]>;
  sopInstanceUid: string;
  frameNumber: number | null;
  label: string;
}

/** 表示中の画像が、所見の画像（フレーム）か。 */
export function showsImage(imageId: string | undefined, sop: string, frameNumber: number | null): boolean {
  return !!imageId && !!resolveImageId(sopIndex([imageId]), sop, frameNumber === null ? undefined : frameNumber - 1);
}

type Vec3 = [number, number, number];

/** 箱の 4 隅。面の行・列の向きに沿わせる。 */
export function boxCorners(from: Vec3, to: Vec3, row: ArrayLike<number>): Vec3[] {
  const d = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
  const along = d[0] * row[0] + d[1] * row[1] + d[2] * row[2];
  const side: Vec3 = [from[0] + row[0] * along, from[1] + row[1] * along, from[2] + row[2] * along];
  const other: Vec3 = [to[0] - row[0] * along, to[1] - row[1] * along, to[2] - row[2] * along];
  return [from, side, to, other];
}

const NS = "http://www.w3.org/2000/svg";
const COLOR = "#ffd54a";

export function attachFindingOverlay(tileId: string, finding: OverlayFinding): () => void {
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("data-testid", "finding-overlay");
  Object.assign(svg.style, { position: "absolute", left: "0", top: "0", width: "100%", height: "100%", pointerEvents: "none", zIndex: "6", overflow: "hidden" });
  let element: HTMLDivElement | null = null;
  const EVENTS = [Enums.Events.IMAGE_RENDERED, Enums.Events.CAMERA_MODIFIED] as string[];
  let frame = 0;
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(draw);
  };

  function add(name: string, attrs: Record<string, string | number>): SVGElement {
    const el = document.createElementNS(NS, name);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    svg.appendChild(el);
    return el;
  }

  function draw(): void {
    frame = 0;
    svg.replaceChildren();
    svg.removeAttribute("data-points");
    const vp = viewportOfTile(tileId);
    const imageId = vp?.getCurrentImageId?.();
    if (!vp || !showsImage(imageId, finding.sopInstanceUid, finding.frameNumber)) return;
    const row = planeOfImage(imageId!)?.rowCosines ?? [1, 0, 0];
    const world = finding.shape === "box" ? boxCorners(finding.points[0], finding.points[1], row) : finding.points;
    const pts = world.map((p) => {
      const c = vp.worldToCanvas(p);
      return [c[0], c[1]] as const;
    });
    const stroke = { stroke: COLOR, "stroke-width": 2, fill: "none" };
    if (finding.shape === "point") add("circle", { cx: pts[0][0], cy: pts[0][1], r: 9, ...stroke });
    else add("polygon", { points: pts.map((p) => p.join(",")).join(" "), ...stroke });
    const x = Math.min(...pts.map((p) => p[0]));
    const y = Math.min(...pts.map((p) => p[1]));
    add("text", {
      x, y: y - (finding.shape === "point" ? 14 : 6), fill: COLOR, "font-size": 13, "font-weight": 700,
      stroke: "#000", "stroke-width": 3, "paint-order": "stroke",
    }).textContent = finding.label;
    svg.setAttribute("data-points", pts.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" "));
  }

  function bind(): void {
    const next = tileElement(tileId);
    if (next === element && (!next || svg.isConnected)) return;
    if (element) EVENTS.forEach((e) => element!.removeEventListener(e, schedule));
    element = next;
    const host = element?.querySelector(".viewport-element");
    if (element && host) {
      host.appendChild(svg);
      EVENTS.forEach((e) => element!.addEventListener(e, schedule));
    }
  }

  // タイルが作り直されることがあるので、ときどき付け直す
  const timer = window.setInterval(() => {
    bind();
    schedule();
  }, 500);
  bind();
  schedule();

  return () => {
    window.clearInterval(timer);
    if (frame) cancelAnimationFrame(frame);
    if (element) EVENTS.forEach((e) => element!.removeEventListener(e, schedule));
    svg.remove();
  };
}
