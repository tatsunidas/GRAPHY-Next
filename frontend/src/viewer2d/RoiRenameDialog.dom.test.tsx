// @vitest-environment jsdom
/* 名前の一括変更の窓: 空では押せない・入力で押せる・連番の有無・Esc とキャンセルで呼ばない、を実際に描いて見る。 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

const mount = async (onApply: (n: string, numbered: boolean) => void, onClose: () => void) => {
  const { I18nProvider } = await import("../i18n/i18n");
  const { RoiRenameDialog } = await import("./RoiRenameDialog");
  await act(async () => {
    root.render(createElement(I18nProvider, null, createElement(RoiRenameDialog, { count: 3, onApply, onClose })));
  });
};
const q = <T extends HTMLElement>(id: string) => host.querySelector(`[data-testid="${id}"]`) as T;
const type = async (el: HTMLInputElement, v: string) => {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => { set.call(el, v); el.dispatchEvent(new Event("input", { bubbles: true })); });
};

beforeEach(() => {
  vi.resetModules();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("RoiRenameDialog", () => {
  it("空欄では［変更］が押せず、呼ばれない", async () => {
    const apply = vi.fn();
    await mount(apply, vi.fn());
    expect(q<HTMLButtonElement>("roi-rename-apply").disabled).toBe(true);
    await act(async () => { q<HTMLButtonElement>("roi-rename-apply").click(); });
    expect(apply).not.toHaveBeenCalled();
    await type(q<HTMLInputElement>("roi-rename-input"), "   ");
    expect(q<HTMLButtonElement>("roi-rename-apply").disabled).toBe(true);
  });
  it("既定のまま（連番なし）で名前を入れて［変更］→ (名前, false)。見出しに件数", async () => {
    const apply = vi.fn();
    await mount(apply, vi.fn());
    expect(q("roi-rename-dialog").textContent).toContain("3");
    await type(q<HTMLInputElement>("roi-rename-input"), "腫瘍");
    await act(async () => { q<HTMLButtonElement>("roi-rename-apply").click(); });
    expect(apply).toHaveBeenCalledWith("腫瘍", false);
  });
  it("連番を ON にすると (名前, true)", async () => {
    const apply = vi.fn();
    await mount(apply, vi.fn());
    await type(q<HTMLInputElement>("roi-rename-input"), "腫瘍");
    await act(async () => { q<HTMLInputElement>("roi-rename-numbered").click(); });
    await act(async () => { q<HTMLButtonElement>("roi-rename-apply").click(); });
    expect(apply).toHaveBeenCalledWith("腫瘍", true);
  });
  it("Esc で閉じ、適用は呼ばれない（負例）", async () => {
    const apply = vi.fn(), close = vi.fn();
    await mount(apply, close);
    await type(q<HTMLInputElement>("roi-rename-input"), "腫瘍");
    await act(async () => { q("roi-rename-dialog").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(close).toHaveBeenCalledTimes(1);
    expect(apply).not.toHaveBeenCalled();
  });
});
