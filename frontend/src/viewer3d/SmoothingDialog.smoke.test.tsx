// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 平滑化ダイアログの DOM 煙テスト: ビューは fakeView（状態を持つ偽物）。
// 既定のまま開く→σ を動かす→計算中の表示と［中止］→メモリ不足の表示、を通す。
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n/i18n";
import type { VtkSmoothingState, VtkVolumeView } from "../viewer/vtkVolumeView";
import { SmoothingDialog } from "./SmoothingDialog";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function fakeView() {
  let st: VtkSmoothingState = { sigmaMm: 0, computing: false, progress: 0 };
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach((l) => l());
  const setSmoothing = vi.fn((s: number) => {
    st = { sigmaMm: s, computing: true, progress: 0.4 };
    emit();
    return true;
  });
  const cancelSmoothing = vi.fn(() => {
    st = { sigmaMm: 0, computing: false, progress: 0 };
    emit();
  });
  const view = {
    getSmoothing: () => st,
    onSmoothingChanged: (cb: () => void) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    setSmoothing,
    cancelSmoothing,
  } as unknown as VtkVolumeView;
  return {
    view,
    setSmoothing,
    cancelSmoothing,
    set: (next: VtkSmoothingState) => {
      st = next;
      emit();
    },
  };
}

let host: HTMLDivElement;
let root: Root;
const q = (id: string) => host.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
const mount = async (view: VtkVolumeView, onClose = () => undefined) => {
  await act(async () => {
    root.render(createElement(I18nProvider, null, createElement(SmoothingDialog, { view, onClose })));
  });
};
const setRange = async (v: number) => {
  const el = q("smooth-sigma") as HTMLInputElement;
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    set.call(el, String(v));
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("SmoothingDialog", () => {
  it("既定は『なし』で、進捗・メモリ不足の表示は出ない。注記（表示だけ・適用範囲）は常にある", async () => {
    const f = fakeView();
    await mount(f.view);
    expect(q("smooth-dialog")).not.toBeNull();
    expect(q("smooth-sigma-value")!.textContent).toMatch(/なし|Off/);
    expect(q("smooth-progress")).toBeNull();
    expect(q("smooth-unavailable")).toBeNull();
    expect(host.textContent).toMatch(/表示だけ|Display only/);
  });

  it("スライダーを 1.5 にすると setSmoothing(1.5)。計算中は進捗と［中止］、中止で 0 に戻る", async () => {
    const f = fakeView();
    await mount(f.view);
    await setRange(1.5);
    expect(f.setSmoothing).toHaveBeenCalledWith(1.5);
    expect(q("smooth-progress")!.textContent).toMatch(/40/);
    expect((q("smooth-sigma") as HTMLInputElement).disabled).toBe(true);
    await act(async () => q("smooth-cancel")!.click());
    expect(f.cancelSmoothing).toHaveBeenCalledTimes(1);
    expect(q("smooth-progress")).toBeNull();
    expect(q("smooth-sigma-value")!.textContent).toMatch(/なし|Off/);
  });

  it("完了後は σ の値を表示し、メモリ不足は理由つきで表示する", async () => {
    const f = fakeView();
    await mount(f.view);
    await act(async () => f.set({ sigmaMm: 2, computing: false, progress: 1 }));
    expect(q("smooth-sigma-value")!.textContent).toContain("2.0 mm");
    expect(q("smooth-progress")).toBeNull();
    await act(async () => f.set({ sigmaMm: 0, computing: false, progress: 0, unavailable: { reason: "memory", neededMb: 3100 } }));
    expect(q("smooth-unavailable")!.textContent).toContain("3100");
  });

  it("閉じるボタンで onClose", async () => {
    const f = fakeView();
    const onClose = vi.fn();
    await mount(f.view, onClose);
    await act(async () => q("smooth-close")!.click());
    expect(onClose).toHaveBeenCalled();
  });
});
