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

async function mount(
  initial: ToneState,
  onReset: () => { center: number; width: number } | null = () => null,
  onRangePick?: (done: (r: import("../viewer/viewerCommands").RangePickResult) => void) => () => void,
) {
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
      onApply, onReset, onClose: () => {}, readTone: () => state, onTone, onRangePick,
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
  it("リセットは窓を当て直さず、欄に戻った値を出す（線形・VOI LUT とも）", async () => {
    for (const tone of ["voilut", "linear"] as const) {
      const m = await mount({ choice: "dicom", tone, dicom: tone, hasLut: true, locked: false }, () => ({ center: 128, width: 255 }));
      const reset = [...document.querySelectorAll("button")].find((b) => b.textContent === "Reset" || b.textContent === "リセット")!;
      await act(async () => reset.click());
      expect(m.onApply).not.toHaveBeenCalled();
      const fields = [...document.querySelectorAll<HTMLInputElement>('[data-testid="wl-adjust-dialog"] input:not([type="range"])')];
      expect(fields.map((i) => i.value)).toEqual(["128", "255"]);
      await act(async () => root.render(null));
    }
  });
});

describe("WwWlAdjustDialog: 範囲から自動", () => {
  const linear: ToneState = { choice: "dicom", tone: "linear", dicom: "linear", hasLut: false, locked: false };
  const button = () => document.querySelector<HTMLButtonElement>('[data-testid="wl-adjust-range"]')!;

  it("押すと押した状態になり、結果の窓を当てて戻る", async () => {
    let done!: (r: import("../viewer/viewerCommands").RangePickResult) => void;
    const stop = vi.fn();
    const m = await mount(linear, () => null, (d) => { done = d; return stop; });
    await act(async () => button().click());
    expect(button().getAttribute("aria-pressed")).toBe("true");
    await act(async () => done({ ok: true, center: 55, width: 120 }));
    expect(m.onApply).toHaveBeenCalledWith(55, 120);
    expect(button().getAttribute("aria-pressed")).toBe("false");
  });
  it("Esc と 2 度押しで中止し、窓は変えない", async () => {
    const stop = vi.fn();
    const m = await mount(linear, () => null, () => stop);
    await act(async () => button().click());
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    expect(stop).toHaveBeenCalledTimes(1);
    expect(button().getAttribute("aria-pressed")).toBe("false");
    await act(async () => button().click());
    await act(async () => button().click());
    expect(stop).toHaveBeenCalledTimes(2);
    expect(m.onApply).not.toHaveBeenCalled();
  });
  it("閉じる（外れる）と中止する。渡されなければボタンを出さない", async () => {
    const stop = vi.fn();
    await mount(linear, () => null, () => stop);
    await act(async () => button().click());
    await act(async () => root.unmount());
    expect(stop).toHaveBeenCalledTimes(1);
    root = createRoot(host);
    await mount(linear);
    expect(button()).toBeNull();
  });
});
