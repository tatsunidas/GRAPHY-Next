// @vitest-environment jsdom
/* 新しい塗りの範囲の選択と、時相ごとに分けるボタン（確認の窓）を実際に描いて操作する。 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ mode: "shared", split: vi.fn(async () => "ok") }));
vi.mock("../viewer/maskPhases", () => ({
  getNewPaintPhaseMode: () => h.mode,
  setNewPaintPhaseMode: (m: string) => { h.mode = m; },
  splitPhaseMask: h.split,
}));
vi.mock("../i18n/i18n", () => ({ useI18n: () => ({ t: (k: string) => k }) }));

import { PhaseScopeSelect, PhaseSplitButton } from "./MaskPhaseControls";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const q = (id: string) => host.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  h.split.mockClear();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("MaskPhaseControls", () => {
  it("既定は全時相で共有。時相ごとを選べる", async () => {
    await act(async () => { root.render(createElement(PhaseScopeSelect)); });
    const select = q("roi-mgr-phase-mode") as HTMLSelectElement;
    expect(select.value).toBe("shared");
    await act(async () => {
      select.value = "each";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(h.mode).toBe("each");
  });
  it("分けるボタンは確認してから分ける。キャンセルでは何もしない", async () => {
    const done = vi.fn();
    await act(async () => { root.render(createElement(PhaseSplitButton, { maskId: "m", total: 4, onDone: done })); });
    await act(async () => { q("roi-row-phase-split")!.click(); });
    await act(async () => { q("mask-phase-split-cancel")!.click(); });
    expect(h.split).not.toHaveBeenCalled();
    expect(q("mask-phase-split-dialog")).toBeNull();
    await act(async () => { q("roi-row-phase-split")!.click(); });
    await act(async () => { q("mask-phase-split-apply")!.click(); });
    expect(h.split).toHaveBeenCalledWith("m");
    expect(done).toHaveBeenCalled();
    expect(q("mask-phase-split-dialog")).toBeNull();
  });
});
