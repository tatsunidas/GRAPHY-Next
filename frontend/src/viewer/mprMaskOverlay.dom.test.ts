// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// MPR に重ねる層で、左ドラッグが世界座標の指定になる（canvas は偽物）。
import { describe, expect, it, vi } from "vitest";
import { attachMprMaskOverlay, type MprPane } from "./mprMaskOverlay";
import type { AiGrid } from "./aiSegGeometry";

const grid: AiGrid = { dims: [10, 10, 5], spacing: [1, 1, 2], ipp: [0, 0, 0], iop: [1, 0, 0, 0, 1, 0], sliceStep: [0, 0, 2] };

describe("attachMprMaskOverlay", () => {
  it("道具を持つ間だけ左ドラッグを受け、画面の点を世界座標で返す。外側は送らない", async () => {
    HTMLCanvasElement.prototype.getContext = vi.fn(() => null) as never;
    const element = document.createElement("div");
    element.innerHTML = '<div class="viewport-element"></div>';
    document.body.appendChild(element);
    const pane: MprPane = {
      element,
      viewport: () => ({ canvasToWorld: ([x, y]) => [x / 10, y / 10, 4], worldToCanvas: (w) => [w[0] * 10, w[1] * 10] }),
    };
    const overlay = attachMprMaskOverlay([pane], grid, { layers: () => [], shapes: () => [], hidden: () => false }, 5);
    await new Promise((r) => setTimeout(r, 100)); // 層は次の描画で載る
    const canvas = element.querySelector("canvas")!;
    const got: number[][][] = [];
    const press = (x: number, y: number) => {
      canvas.dispatchEvent(new MouseEvent("mousedown", { button: 0, clientX: x, clientY: y, bubbles: true }));
      window.dispatchEvent(new MouseEvent("mouseup"));
    };
    press(30, 20);
    expect(canvas.style.pointerEvents).toBe("none");
    overlay.setPointer({ kind: "point", include: true, done: (_s, world) => got.push(world) });
    press(30, 20);
    press(500, 500);
    expect(got).toEqual([[[3, 2, 4]]]);
    overlay.dispose();
    expect(element.querySelector("canvas")).toBeNull();
  });
});
