// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 手動内視鏡経路オーバーレイの DOM テスト: 操作は host（ビューポート要素）のリスナで拾い、レイヤ自体はポインタを受けない。
// 左ダブルクリックで追加／単発の左クリックでは追加しない／点の左ドラッグで移動（vtk へ渡さない）／点の右ダブルクリックで削除
// ／単発の右クリックでは削除しない／それ以外（点以外の押下・ホイール）は止めない／active=false では何もしない。
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n/i18n";
import type { VtkVolumeView } from "../viewer/vtkVolumeView";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// 画面の (x, y) = 世界の (x, y, 0)。単純な投影・逆投影に差し替える（幾何は別の検査で見る）。
vi.mock("./volumeCut", () => ({ makeCameraProjector: () => (p: [number, number, number]) => [p[0], p[1]] }));
vi.mock("./measure3d", () => ({ makeUnprojector: () => (x: number, y: number) => ({ origin: [x, y, 0], dir: [0, 0, 1] }) }));
vi.mock("./pickInView", () => ({ volumeTransformOf: () => (p: [number, number, number]) => p }));
vi.mock("./scene3d", async () => {
  const store = await import("./endoPathStore");
  return {
    pickPathPoint: (ray: { origin: [number, number, number] }) => ray.origin,
    applyEndoPath: (next: [number, number, number][]) => store.setEndoPath(next),
    // 履歴は持たない（Undo の検査は scene3d 側の責務）。呼ばれた回数と内容だけを見る。
    commitEndoPath: (...a: unknown[]) => {
      commitSpy(...a);
      store.setEndoPath((a[1] as [number, number, number][]).map((p) => [...p] as [number, number, number]));
    },
    commitEndoPathAsCenterline: () => null,
  };
});
const commitSpy = vi.fn();

import { Viewer3DEndoPathOverlay } from "./Viewer3DEndoPathOverlay";
import { getEndoPath, setEndoPath } from "./endoPathStore";

type V3 = [number, number, number];
let host: HTMLDivElement;
let mount: HTMLDivElement;
let root: Root;

const fakeView = {
  onStateChanged: () => () => undefined,
  getSceneParts: () => ({ renderer: { getActiveCamera: () => ({ getPosition: () => [0, 0, 1], getFocalPoint: () => [0, 0, 0], getViewUp: () => [0, 1, 0], getParallelScale: () => 1 }) } }),
} as unknown as VtkVolumeView;

function render(active: boolean): void {
  act(() => {
    root.render(createElement(I18nProvider, null, createElement(Viewer3DEndoPathOverlay, { view: fakeView, active, host, onExit: () => undefined })));
  });
  // 画面の大きさ（jsdom は 0）を与える。SVG の getBoundingClientRect を差し替えて、再描画する。
  const svg = mount.querySelector("svg")!;
  svg.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 300, right: 400, bottom: 300, x: 0, y: 0, toJSON: () => ({}) });
  act(() => {
    window.dispatchEvent(new Event("resize"));
    root.render(createElement(I18nProvider, null, createElement(Viewer3DEndoPathOverlay, { view: fakeView, active, host, onExit: () => undefined })));
  });
}
function ev(type: string, x: number, y: number, button = 0, pointerId = 1): MouseEvent {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button });
  Object.defineProperty(e, "pointerId", { value: pointerId });
  return e;
}
/** 押下が host の下の要素（vtk の canvas）に届いたかを数える。 */
let reachedCanvas = 0;
let canvas: HTMLCanvasElement;
const fire = (type: string, x: number, y: number, button = 0, target: EventTarget = canvas) => act(() => void target.dispatchEvent(ev(type, x, y, button)));

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("graphy.locale", "ja");
  commitSpy.mockReset();
  setEndoPath([]);
  reachedCanvas = 0;
  host = document.createElement("div");
  canvas = document.createElement("canvas");
  host.appendChild(canvas);
  host.addEventListener("pointerdown", () => reachedCanvas++); // vtk のリスナ（バブル段階）の代わり
  mount = document.createElement("div");
  document.body.append(host, mount);
  root = createRoot(mount);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  mount.remove();
  setEndoPath([]);
});

describe("Viewer3DEndoPathOverlay（手動内視鏡経路のマウス操作）", () => {
  it("レイヤ自体はポインタを受けない（回転・ズーム・パンを妨げない）。操作のバーだけが受ける", () => {
    render(true);
    const svg = mount.querySelector("svg")!;
    expect((svg.parentElement as HTMLElement).style.pointerEvents).toBe("none");
    expect(svg.style.pointerEvents).toBe("none");
    const bar = Array.from(mount.querySelectorAll("button")).find((b) => b.textContent === "中心線化")?.parentElement;
    expect((bar as HTMLElement).style.pointerEvents).toBe("auto"); // 操作のバーは押せる
  });

  it("左ダブルクリックで点が 1 つ増える。単発の左クリックでは増えない（負例）", () => {
    render(true);
    fire("pointerdown", 100, 80);
    fire("pointerup", 100, 80);
    fire("click", 100, 80);
    expect(getEndoPath()).toHaveLength(0);
    fire("dblclick", 100, 80);
    expect(getEndoPath()).toEqual([[100, 80, 0]]);
    expect(commitSpy).toHaveBeenCalledTimes(1);
  });

  it("既にある点の上のダブルクリックでは、重ねて足さない", () => {
    render(true);
    setEndoPath([[100, 80, 0]]);
    render(true);
    fire("dblclick", 103, 82);
    expect(getEndoPath()).toHaveLength(1);
  });

  it("点の左ドラッグで点が動き、押下は vtk（下の要素）へ渡らない。動いたときだけ 1 コマンド", () => {
    setEndoPath([[100, 80, 0], [200, 150, 0]]);
    render(true);
    fire("pointerdown", 101, 81, 0);
    expect(reachedCanvas).toBe(0); // 回転を始めない
    act(() => void document.body.dispatchEvent(ev("pointermove", 140, 120)));
    expect(getEndoPath()[0]).toEqual([140, 120, 0]);
    expect(getEndoPath()[1]).toEqual([200, 150, 0]);
    expect(commitSpy).not.toHaveBeenCalled(); // ドラッグ中は記録しない
    act(() => void document.body.dispatchEvent(ev("pointerup", 140, 120)));
    expect(commitSpy).toHaveBeenCalledTimes(1);
    expect((commitSpy.mock.calls[0][1] as V3[])[0]).toEqual([140, 120, 0]);
  });

  it("点をクリックしただけ（動かさない）では記録しない", () => {
    setEndoPath([[100, 80, 0]]);
    render(true);
    fire("pointerdown", 100, 80, 0);
    act(() => void document.body.dispatchEvent(ev("pointerup", 100, 80)));
    expect(commitSpy).not.toHaveBeenCalled();
  });

  it("点以外の左押下・中ボタン・右ボタンは、止めずに vtk へ渡す。ホイールも止めない", () => {
    setEndoPath([[100, 80, 0]]);
    render(true);
    fire("pointerdown", 300, 250, 0);
    fire("pointerdown", 300, 250, 1);
    fire("pointerdown", 300, 250, 2);
    expect(reachedCanvas).toBe(3);
    let wheel = 0;
    host.addEventListener("wheel", () => wheel++);
    act(() => void canvas.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 100 })));
    expect(wheel).toBe(1);
    // 点の上でも、中ボタン（パン）は通す
    fire("pointerdown", 100, 80, 1);
    expect(reachedCanvas).toBe(4);
  });

  it("点の右ダブルクリックで削除する。単発の右クリックでは削除せず、vtk（W/L）へ渡す（負例）", () => {
    setEndoPath([[100, 80, 0], [200, 150, 0]]);
    render(true);
    fire("pointerdown", 100, 80, 2);
    expect(reachedCanvas).toBe(1);
    expect(getEndoPath()).toHaveLength(2);
    fire("pointerdown", 100, 80, 2); // 2 回目
    expect(reachedCanvas).toBe(1); // 2 回目は vtk に渡さない
    expect(getEndoPath()).toEqual([[200, 150, 0]]);
    expect(commitSpy).toHaveBeenCalledTimes(1);
  });

  it("別の点を続けて右クリックしても、ダブルクリックと見なさない", () => {
    setEndoPath([[100, 80, 0], [200, 150, 0]]);
    render(true);
    fire("pointerdown", 100, 80, 2);
    fire("pointerdown", 200, 150, 2);
    expect(getEndoPath()).toHaveLength(2);
  });

  it("対になる離上は vtk へ渡さないが、host の外での離上は止めない（次の離上を巻き込まない）", () => {
    setEndoPath([[100, 80, 0]]);
    render(true);
    let upReached = 0;
    host.addEventListener("pointerup", () => upReached++);
    fire("pointerdown", 100, 80, 0);
    act(() => void canvas.dispatchEvent(ev("pointerup", 100, 80)));
    expect(upReached).toBe(0); // 対の離上は渡さない
    fire("pointerdown", 300, 250, 0); // 次の通常の操作
    act(() => void canvas.dispatchEvent(ev("pointerup", 300, 250)));
    expect(upReached).toBe(1); // 巻き込まれない
    // host の外で離した場合
    fire("pointerdown", 100, 80, 0);
    act(() => void document.body.dispatchEvent(ev("pointerup", 100, 80)));
    fire("pointerdown", 300, 250, 0);
    act(() => void canvas.dispatchEvent(ev("pointerup", 300, 250)));
    expect(upReached).toBe(2);
  });

  it("active=false では何も起きない（追加も、押下の横取りも）", () => {
    setEndoPath([[100, 80, 0]]);
    render(false);
    fire("dblclick", 200, 150);
    fire("pointerdown", 100, 80, 0);
    expect(getEndoPath()).toHaveLength(1);
    expect(reachedCanvas).toBe(1);
  });

  it("Delete キーで選択中の点を削除する", () => {
    setEndoPath([[100, 80, 0], [200, 150, 0]]);
    render(true);
    fire("pointerdown", 200, 150, 0); // 選択
    act(() => void document.body.dispatchEvent(ev("pointerup", 200, 150)));
    act(() => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true })));
    expect(getEndoPath()).toEqual([[100, 80, 0]]);
  });
});
