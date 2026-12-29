/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * はさみの「自由曲線」。ドラッグした線の始点と終点をつなぎ、内側を塗り先に塗る・消す。
 * 上流のはさみと同じく、表示中の 1 枚だけに書き、ロックと編集の規則を通す。
 */
import { cache, getEnabledElement } from "@cornerstonejs/core";
import { BaseTool, segmentation as csSeg } from "@cornerstonejs/tools";
import { worldSpacingOf, worldToImageCoords } from "./imageCoords";
import { roiPointsPx } from "./roiRead";
import { rasterizeRoiPx } from "./roiRaster";
import { getSegEditTarget } from "./roiMaskStore";
import { getScissors } from "./scissorsStore";
import { recordToolPaint, sliceGuard } from "./writeGuard";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyObj = Record<string, any>;

export const LASSO_TOOL_NAME = "GraphyLasso";

/** 画素の座標で囲んだ内側を、ラベル画像の 1 枚へ書く。書き換えた数を返す。 */
export function paintPolygon(segId: string, sourceId: string, segIndex: number, erase: boolean, pointsPx: Array<[number, number]>): number {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const ids = ((csSeg as any).getLabelmapImageIds?.(segId) as string[] | undefined) ?? [];
  const z = ids.findIndex((id) => (cache.getImage(id) as AnyObj | undefined)?.referencedImageId === sourceId);
  const labelmap = z < 0 ? undefined : (cache.getImage(ids[z]) as AnyObj);
  const vm = labelmap?.voxelManager;
  if (!vm || pointsPx.length < 3) return 0;
  const cols = Number(labelmap.columns ?? labelmap.width);
  const rows = Number(labelmap.rows ?? labelmap.height);
  const fg = rasterizeRoiPx("PlanarFreehandROI", pointsPx, true, cols, rows);
  if (!fg) return 0;
  const next = erase ? 0 : segIndex;
  const guard = sliceGuard(segId, sourceId, next, segIndex);
  const priors: { z: number; i: number; before: number }[] = [];
  for (let i = 0; i < fg.length; i++) {
    if (!fg[i]) continue;
    const before = vm.getAtIndex(i) as number;
    if (!guard.allows(i)) continue;
    guard.take(i);
    if (before === next) continue;
    priors.push({ z, i, before });
    vm.setAtIndex(i, next);
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (csSeg as any).triggerSegmentationEvents.triggerSegmentationDataModified(segId, [z], segIndex);
  recordToolPaint(segId, ids, priors, segIndex);
  return priors.length;
}

export class LassoTool extends BaseTool {
  static toolName = LASSO_TOOL_NAME;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  constructor(props: AnyObj = {}) {
    super(props, { supportedInteractionTypes: ["Mouse"], configuration: {} });
  }

  preMouseDownCallback(evt: AnyObj): boolean {
    const element = evt.detail.element as HTMLDivElement;
    const viewport = (getEnabledElement(element) as AnyObj | undefined)?.viewport;
    const sourceId = viewport?.getCurrentImageId?.() as string | undefined;
    const target = getSegEditTarget();
    if (!sourceId || !target.segmentationId) return true;
    const rect = element.getBoundingClientRect();
    const canvas: Array<[number, number]> = [evt.detail.currentPoints.canvas as [number, number]];

    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("data-testid", "lasso-outline");
    svg.style.cssText = "position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:5";
    const line = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
    line.setAttribute("fill", "none");
    line.setAttribute("stroke", "#ffd23f");
    line.setAttribute("stroke-width", "2");
    line.setAttribute("stroke-dasharray", "5 4");
    svg.appendChild(line);
    element.appendChild(svg);

    const move = (e: MouseEvent) => {
      canvas.push([e.clientX - rect.left, e.clientY - rect.top]);
      line.setAttribute("points", canvas.map((p) => p.join(",")).join(" "));
    };
    const end = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      window.removeEventListener("keydown", key, true);
      svg.remove();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      end();
    };
    const up = () => {
      end();
      try {
        const world = canvas.map((p) => viewport.canvasToWorld(p) as number[]);
        const basis = worldSpacingOf(sourceId);
        const points = roiPointsPx(world, (w) => worldToImageCoords(sourceId, w as [number, number, number]) as [number, number], basis.col, basis.row) as Array<[number, number]>;
        paintPolygon(target.segmentationId as string, sourceId, target.segmentIndex || 1, getScissors().op === "erase", points);
        viewport.render?.();
      } catch (e) {
        console.warn("[lasso] failed", e);
      }
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
    window.addEventListener("keydown", key, true);
    return true;
  }
}
