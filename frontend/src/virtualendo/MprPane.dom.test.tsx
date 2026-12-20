// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 断面のパネルの描き直し。深さが変わるたびに、1 回だけ描く（内視鏡の再生中は毎コマ変わる）。 */
import { Profiler, act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ResliceVolume, Vec3 } from "../viewer/reslice";
import { MprPane, type MprPaneProps } from "./MprPane";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const vol: ResliceVolume = { data: new Float32Array(20 * 16 * 12), dimensions: [20, 16, 12], spacing: [1, 1, 2], origin: [0, 0, 0], direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
const colors = { axial: "#f00", coronal: "#0f0", sagittal: "#00f" };

let host: HTMLDivElement;
let root: Root;
/** 表示先（DOM にある canvas）へ描いた回数。 */
let shown = 0;
let commits = 0;
const origGetContext = HTMLCanvasElement.prototype.getContext;

function draw(center: Vec3, wlCenter = 0): void {
  const props: MprPaneProps = { axis: "axial", label: "Axial", vol, center, wl: { center: wlCenter, width: 400 }, scheme: "LPS" as MprPaneProps["scheme"], colors, crosshair: true, resetKey: 0, onCenter: () => undefined, onWl: () => undefined };
  act(() => root.render(createElement(Profiler, { id: "pane", onRender: () => void commits++ }, createElement(MprPane, props))));
}

beforeEach(() => {
  shown = 0;
  commits = 0;
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
    observe(): void {}
    disconnect(): void {}
  };
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { value: 300, configurable: true });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { value: 240, configurable: true });
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement) {
    const onScreen = this.isConnected;
    return {
      createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      putImageData: () => undefined,
      setTransform: () => undefined,
      fillRect: () => undefined,
      drawImage: () => void (onScreen && shown++),
    };
  } as unknown as HTMLCanvasElement["getContext"];
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  HTMLCanvasElement.prototype.getContext = origGetContext;
  delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
  delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight;
});

describe("MprPane の描き直し", () => {
  it("既定のまま開くと、断面が描かれる", () => {
    draw([10, 8, 4]);
    expect(shown).toBeGreaterThanOrEqual(1);
  });

  it("深さを 60 回変えると、そのたびに 1 回だけ描き、描き直しのための再描画（2 回目のコミット）は起きない", () => {
    draw([10, 8, 0]);
    const s0 = shown;
    const c0 = commits;
    for (let i = 1; i <= 60; i++) draw([10, 8, i * 0.3]);
    expect(shown - s0).toBe(60);
    expect(commits - c0).toBe(60);
  });

  it("W/L を変えると描き直す。面内の移動（深さが同じ）でも、十字線のために 1 回だけコミットする", () => {
    draw([10, 8, 4]);
    const s0 = shown;
    draw([10, 8, 4], 50);
    expect(shown - s0).toBe(1);
    const c0 = commits;
    draw([11, 8, 4]);
    expect(commits - c0).toBe(1);
  });
});
