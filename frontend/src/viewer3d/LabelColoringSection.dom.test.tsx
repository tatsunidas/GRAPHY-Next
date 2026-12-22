// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 「ROI の色で体積を塗る」の DOM 煙テスト: 既定のまま開く → ROI 0 件では押せない → ROI を足す → チェック → 外の扱い → 状態の案内。
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { I18nProvider } from "../i18n/i18n";
import { LabelColoringSection } from "./LabelColoringSection";
import {
  addSceneObject,
  clearSceneObjects,
  getLabelColoring,
  setLabelColoring,
  setLabelColoringStatus,
  type SceneObject,
} from "./scene3dStore";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roi = (id: string): SceneObject => ({
  id,
  kind: "roi",
  name: id,
  color: [1, 0, 0],
  opacity: 0.5,
  visible: true,
  displayMode: "float",
  representation: "surface",
});

let host: HTMLDivElement;
let root: Root;
const q = (id: string) => host.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
const render = (cinematicOn: boolean) =>
  act(() => root.render(createElement(I18nProvider, null, createElement(LabelColoringSection, { cinematicOn }))));

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  clearSceneObjects();
  setLabelColoring({ enabled: false, outside: "keep" });
  setLabelColoringStatus({ state: "idle" });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  clearSceneObjects();
});

describe("LabelColoringSection", () => {
  it("既定: ROI が 0 件ではチェックを押せず、案内が出る", () => {
    render(true);
    const cb = q("viewer3d-label-coloring") as HTMLInputElement;
    expect(cb.disabled).toBe(true);
    expect(cb.checked).toBe(false);
    expect(q("viewer3d-label-status")?.dataset.state).toBe("empty");
    expect(q("viewer3d-label-outside-keep")).toBeNull();
  });

  it("ROI を足すと押せる。チェックで有効になり、外の扱いを切り替えられる", () => {
    render(true);
    act(() => addSceneObject(roi("roi-1")));
    const cb = q("viewer3d-label-coloring") as HTMLInputElement;
    expect(cb.disabled).toBe(false);
    expect(q("viewer3d-label-status")).toBeNull(); // オフのあいだは何も出さない
    act(() => cb.click());
    expect(getLabelColoring()).toEqual({ enabled: true, outside: "keep" });
    expect(q("viewer3d-label-outside-keep")?.getAttribute("aria-pressed")).toBe("true");
    act(() => q("viewer3d-label-outside-hide")!.click());
    expect(getLabelColoring().outside).toBe("hide");
    expect(q("viewer3d-label-outside-hide")?.getAttribute("aria-pressed")).toBe("true");
    act(() => cb.click());
    expect(getLabelColoring().enabled).toBe(false);
  });

  it("状態の案内: 準備中 → 件数と GPU の量 → 載せられない → 多すぎる", () => {
    render(true);
    act(() => {
      addSceneObject(roi("roi-1"));
      setLabelColoring({ enabled: true });
      setLabelColoringStatus({ state: "preparing" });
    });
    expect(q("viewer3d-label-status")?.dataset.state).toBe("preparing");
    act(() => setLabelColoringStatus({ state: "ok", count: 3, bytes: 79 * 1024 * 1024 }));
    const ok = q("viewer3d-label-status")!;
    expect(ok.dataset.state).toBe("ok");
    expect(ok.textContent).toMatch(/3/);
    expect(ok.textContent).toMatch(/\+79 MB/);
    act(() => setLabelColoringStatus({ state: "oom", bytes: 200 * 1024 * 1024 }));
    expect(q("viewer3d-label-status")?.getAttribute("role")).toBe("alert");
    expect(q("viewer3d-label-status")?.textContent).toMatch(/200 MB/);
    act(() => setLabelColoringStatus({ state: "too-many", count: 300 }));
    expect(q("viewer3d-label-status")?.textContent).toMatch(/300/);
  });

  it("シネマティックがオフのときは、オンにすると効く旨を出す", () => {
    render(false);
    act(() => {
      addSceneObject(roi("roi-1"));
      setLabelColoring({ enabled: true });
    });
    expect(q("viewer3d-label-status")?.textContent ?? "").not.toBe("");
    expect(q("viewer3d-label-status")?.dataset.state).toBe("idle");
  });

  it("準備中: 合成の進みは「n / N」とバー、転送中は文言だけ（バーは流れる帯）。終われば進捗の部品は消える", () => {
    render(true);
    act(() => addSceneObject(roi("roi-1")));
    act(() => setLabelColoring({ enabled: true }));
    act(() => setLabelColoringStatus({ state: "preparing", phase: "compose", done: 12, total: 82 }));
    const st = q("viewer3d-label-status")!;
    expect(st.dataset.state).toBe("preparing");
    expect(st.textContent).toContain("12 / 82");
    const pr = q("viewer3d-label-progress")!;
    expect(pr.dataset.done).toBe("12");
    expect(pr.dataset.total).toBe("82");
    expect(pr.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe(String(Math.round((12 / 82) * 100)));
    act(() => setLabelColoringStatus({ state: "preparing", phase: "upload" }));
    expect(q("viewer3d-label-status")!.textContent).toContain("GPU");
    expect(q("viewer3d-label-progress")!.dataset.total).toBe("");
    expect(q("viewer3d-label-progress")!.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBeNull(); // 総数不明は流れる帯
    act(() => setLabelColoringStatus({ state: "ok", count: 82, bytes: 1024 * 1024 }));
    expect(q("viewer3d-label-progress")).toBeNull();
    expect(q("viewer3d-label-status")!.dataset.state).toBe("ok");
  });
});
