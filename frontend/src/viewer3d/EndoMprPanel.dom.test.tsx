// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Centerline3D } from "../viewer/centerline";
import { I18nProvider } from "../i18n/i18n";
import { createEndoController } from "../viewer/endoscopy";
import type { ResliceVolume } from "../viewer/reslice";
import { EndoMprPanel } from "./EndoMprPanel";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const vol: ResliceVolume = {
  data: new Int16Array(40 * 40 * 40),
  dimensions: [40, 40, 40],
  spacing: [1, 1, 1],
  origin: [-20, -20, -20],
  direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
};

let host: HTMLDivElement;
let root: Root;
const puts: number[] = [];

beforeEach(() => {
  puts.length = 0;
  HTMLCanvasElement.prototype.getContext = vi.fn(function (this: HTMLCanvasElement) {
    return {
      createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      putImageData: () => puts.push(this.width),
    };
  }) as never;
  vi.stubGlobal("requestAnimationFrame", (cb: () => void) => (cb(), 0));
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

/** カメラへ書いた値を控えるだけの描画先で、実物の内視鏡コントローラを動かす。 */
function makeController() {
  const written: Record<string, number[]> = {};
  const camera = {
    setPosition: (...v: number[]) => (written.position = v),
    setFocalPoint: (...v: number[]) => (written.focal = v),
    setViewUp: () => undefined,
    setViewAngle: () => undefined,
    setClippingRange: () => undefined,
  };
  const sub = () => ({ unsubscribe: () => undefined });
  let move: ((c: unknown) => void) | null = null;
  let down: ((c: unknown) => void) | null = null;
  const interactor = {
    getInteractorStyle: () => null,
    setInteractorStyle: () => undefined,
    onLeftButtonPress: (f: (c: unknown) => void) => ((down = f), sub()),
    onMouseMove: (f: (c: unknown) => void) => ((move = f), sub()),
    onLeftButtonRelease: sub,
    onMouseWheel: sub,
  };
  const renderer = { getRenderWindow: () => ({ getInteractor: () => interactor }), getActiveCamera: () => camera };
  const cl = new Centerline3D();
  cl.addControlPoint([-10, 0, 0]);
  cl.addControlPoint([10, 0, 0]);
  const ctrl = createEndoController({ renderer, render: () => undefined }, cl);
  act(() => ctrl.start());
  const look = (dx: number) => act(() => {
    down!({ position: { x: 0, y: 0 } });
    move!({ position: { x: dx, y: 0 } });
  });
  return { ctrl, written, look };
}

const q = (id: string) => host.querySelector(`[data-testid="${id}"]`)!;
const num = (el: Element, a: string) => Number(el.getAttribute(a));

describe("EndoMprPanel", () => {
  it("3 面が出て、印がカメラの位置になり、位置と見回しに追従する", () => {
    const { ctrl, written, look } = makeController();
    act(() => root.render(<I18nProvider><EndoMprPanel controller={ctrl} volumeId="v" loadVolume={() => vol} loadVoi={() => null} /></I18nProvider>));
    expect(["ax", "cor", "sag"].map((k) => !!q(`endo-mpr-${k}`))).toEqual([true, true, true]);
    expect(puts.length).toBe(3);
    // 姿勢はカメラへ書いた値と同じ。印の図の座標は (x - origin) + 0.5。
    expect(ctrl.getPose()!.position).toEqual(written.position);
    expect(num(q("endo-mpr-marker-ax"), "cx")).toBeCloseTo(-10 + 20 + 0.5, 6);

    act(() => ctrl.setU(1));
    expect(num(q("endo-mpr-marker-ax"), "cx")).toBeCloseTo(10 + 20 + 0.5, 6);
    expect(puts.length).toBe(6);

    // 見回し（ドラッグ）で矢印が回り、断面は描き直さない。
    const arrow = () => [num(q("endo-mpr-arrow-ax"), "x2") - num(q("endo-mpr-arrow-ax"), "x1"), num(q("endo-mpr-arrow-ax"), "y2") - num(q("endo-mpr-arrow-ax"), "y1")];
    const before = arrow();
    look(100);
    const after = arrow();
    expect(Math.hypot(after[0] - before[0], after[1] - before[1])).toBeGreaterThan(1);
    expect(puts.length).toBe(6);
    const f = ctrl.getPose()!.forward;
    expect(Math.atan2(after[1], after[0])).toBeCloseTo(Math.atan2(f[1], f[0]), 6);
  });

  it("経路のクリック・ドラッグで移動し、ハンドルのドラッグで向きが変わる。経路の外と右ドラッグでは動かない", () => {
    const { ctrl } = makeController();
    act(() => root.render(<I18nProvider><EndoMprPanel controller={ctrl} volumeId="v" loadVolume={() => vol} loadVoi={() => null} /></I18nProvider>));
    // 40×40 の図を 400×400 の枠に出す（1 図の画素 = 10 画面の px）。
    const cell = q("endo-mpr-ax") as HTMLElement;
    cell.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 400 }) as DOMRect;
    const fire = (type: string, x: number, y: number, button = 0) =>
      act(() => {
        const e = new MouseEvent(type, { bubbles: true, clientX: x * 10, clientY: y * 10, button });
        cell.dispatchEvent(e);
      });
    const at = (worldX: number) => worldX + 20.5; // 経路は y=0 の x 軸（図の y = 20.5）

    fire("pointerdown", at(5), 20.5);
    expect(ctrl.getPose()!.position[0]).toBeCloseTo(5, 0);
    fire("pointermove", at(-3), 24); // ドラッグ中は経路から離れても付いていく
    expect(ctrl.getPose()!.position[0]).toBeCloseTo(-3, 0);
    fire("pointerup", at(-3), 24);

    const x0 = ctrl.getPose()!.position[0];
    fire("pointerdown", at(5), 5); // 経路の外
    fire("pointerup", at(5), 5);
    fire("pointerdown", at(8), 20.5, 2); // 右ボタンは W/L
    fire("pointerup", at(8), 20.5, 2);
    expect(ctrl.getPose()!.position[0]).toBe(x0);

    const h = q("endo-mpr-handle-ax");
    const m = q("endo-mpr-marker-ax");
    fire("pointerdown", num(h, "cx"), num(h, "cy"));
    fire("pointermove", num(m, "cx"), num(m, "cy") + 6); // 真下（+P）へ
    fire("pointerup", num(m, "cx"), num(m, "cy") + 6);
    const f = ctrl.getPose()!.forward;
    expect(f[1]).toBeCloseTo(1, 3);
    expect(ctrl.getPose()!.position[0]).toBe(x0);
  });

  it("ボリュームが読めないときは理由を出す", () => {
    const { ctrl } = makeController();
    act(() => root.render(<I18nProvider><EndoMprPanel controller={ctrl} volumeId="v" loadVolume={() => null} /></I18nProvider>));
    expect(host.querySelector('[data-testid="endo-mpr-ax"]')).toBeNull();
    expect(q("endo-mpr-panel").textContent).not.toBe("");
  });
});
