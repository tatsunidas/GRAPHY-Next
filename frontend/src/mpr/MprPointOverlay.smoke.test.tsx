// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MprPointBar, MprPointOverlay, type PointViewport } from "./MprPointOverlay";
import type { RefPoints } from "../viewer3d/useRefPoints";
import { I18nProvider } from "../i18n/i18n";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const points = (over: Partial<RefPoints> = {}): RefPoints => ({
  ctx: { patientKey: "p", forUid: "f", studyUid: "st", seriesUid: "se", c: 0, t: 0 },
  connected: true,
  points: [
    { uid: "a", label: "P1", lps: [10, 20, 0], visible: true, locked: false },
    { uid: "b", label: "P2", lps: [10, 20, 9], visible: true, locked: false },
    { uid: "c", label: "P3", lps: [30, 30, 0], visible: false, locked: false },
  ],
  selected: null,
  add: vi.fn(),
  select: vi.fn(),
  remove: vi.fn(),
  rename: vi.fn(),
  ...over,
});

// 軸位の面（z=0）。canvas の 1 px = 1 mm。
const vp: PointViewport = {
  canvasToWorld: ([x, y]) => [x, y, 0],
  worldToCanvas: ([x, y]) => [x, y],
  getCamera: () => ({ focalPoint: [0, 0, 0], viewPlaneNormal: [0, 0, -1] }),
  getImageData: () => ({ direction: [1, 0, 0, 0, 1, 0, 0, 0, 1], spacing: [1, 1, 2], dimensions: [100, 100, 10], origin: [0, 0, 0] }),
};

let cleanup = () => {};
afterEach(() => cleanup());

function mount(node: React.ReactNode) {
  const div = document.createElement("div");
  document.body.appendChild(div);
  const root = createRoot(div);
  act(() => root.render(<I18nProvider>{node}</I18nProvider>));
  cleanup = () => {
    act(() => root.unmount());
    div.remove();
  };
  return div;
}
const q = (div: HTMLElement, id: string) => div.querySelector(`[data-testid="${id}"]`) as HTMLElement;
const click = (el: Element) => act(() => void el.dispatchEvent(new MouseEvent("click", { bubbles: true })));

describe("MprPointOverlay", () => {
  function setup(placing: boolean, refPoints = points()) {
    const host = document.createElement("div");
    const canvas = document.createElement("canvas");
    host.appendChild(canvas);
    document.body.appendChild(host);
    const tool = vi.fn(); // 十字線の代わり（要素の mousedown）
    host.addEventListener("mousedown", tool);
    const onPlace = vi.fn(), onOutside = vi.fn();
    const div = mount(<MprPointOverlay hostRef={{ current: host }} viewport={() => vp} refPoints={refPoints} placing={placing} hidden={false} onPlace={onPlace} onOutside={onOutside} />);
    const down = (x: number, y: number, button = 0) => act(() => void canvas.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientX: x, clientY: y, button })));
    return { div, down, tool, onPlace, onOutside, refPoints };
  }

  it("面の上の見える点だけを描く", () => {
    const { div } = setup(false);
    expect([...div.querySelectorAll('[data-testid="mpr-point"]')].map((e) => e.getAttribute("data-label"))).toEqual(["P1"]);
  });
  it("打っていないときは押下を十字線へ通す", () => {
    const s = setup(false);
    s.down(50, 60);
    expect(s.tool).toHaveBeenCalledTimes(1);
    expect(s.onPlace).not.toHaveBeenCalled();
  });
  it("打つ間は左ボタンを先取りして患者座標を渡す。右ボタンは通す", () => {
    const s = setup(true);
    s.down(50, 60);
    expect(s.onPlace).toHaveBeenCalledWith([50, 60, 0]);
    expect(s.tool).not.toHaveBeenCalled();
    s.down(50, 60, 2);
    expect(s.tool).toHaveBeenCalledTimes(1);
    expect(s.onPlace).toHaveBeenCalledTimes(1);
  });
  it("印の上は選ぶだけ。体積の外は足さない", () => {
    const s = setup(true);
    s.down(12, 21);
    expect(s.refPoints.select).toHaveBeenCalledWith("a");
    s.down(500, 60);
    expect(s.onOutside).toHaveBeenCalled();
    expect(s.onPlace).not.toHaveBeenCalled();
  });
});

describe("MprPointBar", () => {
  const props = { placing: false, onTogglePlace: () => {}, onGo: () => {}, placeBlocked: null, failure: null };
  it("選んだ点へ移る", () => {
    const onGo = vi.fn();
    const div = mount(<MprPointBar {...props} refPoints={points({ selected: "b" })} onGo={onGo} />);
    click(q(div, "mpr-point-go"));
    expect(onGo).toHaveBeenCalledWith("b");
  });
  it("2D 窓が無ければ打てず、理由を出す", () => {
    const div = mount(<MprPointBar {...props} refPoints={points({ connected: false, points: [] })} />);
    expect((q(div, "mpr-point-place") as HTMLButtonElement).disabled).toBe(true);
    expect((q(div, "mpr-point-go") as HTMLButtonElement).disabled).toBe(true);
    expect(q(div, "mpr-point-note")).toBeTruthy();
  });
});
