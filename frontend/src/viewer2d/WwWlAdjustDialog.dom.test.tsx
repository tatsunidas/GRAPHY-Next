// @vitest-environment jsdom
/*
 * W/L 調整の「階調」欄の DOM 煙テスト。画素の読み込みは偽物にして、実際に開いて欄を操作する。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ToneState } from "../viewer/tileTone";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("../viewer/histogram", () => ({ loadSlice: vi.fn(async () => null) }));
vi.mock("../viewer/suvStore", () => ({ suvForImageId: () => null }));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  HTMLCanvasElement.prototype.getContext = (() => null) as never;
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function mount(initial: ToneState, onReset: () => { center: number; width: number } | null = () => null) {
  const { I18nProvider } = await import("../i18n/i18n");
  const { WwWlAdjustDialog } = await import("./WwWlAdjustDialog");
  let state = initial;
  const onApply = vi.fn();
  const onTone = vi.fn((choice) => {
    state = { ...state, choice };
    return { center: 40, width: 400 };
  });
  await act(async () => {
    root.render(createElement(I18nProvider, null, createElement(WwWlAdjustDialog, {
      target: { tileIds: ["t1"], imageId: "x", center: 40, width: 400 },
      onApply, onReset, onClose: () => {}, readTone: () => state, onTone,
    })));
  });
  return { onApply, onTone, select: () => document.querySelector<HTMLSelectElement>('[data-testid="wl-adjust-tone"]')! };
}

describe("WwWlAdjustDialog: 階調", () => {
  it("表の無い画像は VOI LUT を選べない。選ぶと窓は当て直さない", async () => {
    const m = await mount({ choice: "dicom", tone: "linear", dicom: "linear", hasLut: false, locked: false });
    expect([...m.select().options].map((o) => [o.value, o.disabled])).toEqual([["dicom", false], ["linear", false], ["sigmoid", false], ["voilut", true]]);
    await act(async () => {
      m.select().value = "sigmoid";
      m.select().dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(m.onTone).toHaveBeenCalledWith("sigmoid");
    expect(m.onApply).not.toHaveBeenCalled();
    expect(m.select().value).toBe("sigmoid");
  });
  it("固定中は線形だけで、操作できず、理由を出す", async () => {
    const m = await mount({ choice: "sigmoid", tone: "linear", dicom: "linear", hasLut: true, locked: true });
    expect(m.select().disabled).toBe(true);
    expect(m.select().value).toBe("linear");
    expect(document.querySelector('[data-testid="wl-adjust-tone-locked"]')).not.toBeNull();
  });
  it("リセットで VOI LUT に戻るときは、返った窓を当て直さない（当て直すと線形になる）", async () => {
    for (const [tone, applied] of [["voilut", 0], ["linear", 1]] as const) {
      const m = await mount({ choice: "dicom", tone, dicom: tone, hasLut: true, locked: false }, () => ({ center: 128, width: 255 }));
      const reset = [...document.querySelectorAll("button")].find((b) => b.textContent === "Reset" || b.textContent === "リセット")!;
      await act(async () => reset.click());
      expect(m.onApply).toHaveBeenCalledTimes(applied);
      await act(async () => root.render(null));
    }
  });
});
