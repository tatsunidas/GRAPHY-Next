// @vitest-environment jsdom
/* 塗りつぶしの切り替えボタン: 初期値の両方・押すと反転して呼ぶ・外の値の変化に追従する、を実際に描いて見る。 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FillToggle } from "./FillToggle";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const render = async (value: boolean, onChange: (v: boolean) => void) => {
  await act(async () => { root.render(createElement(FillToggle, { value, title: "塗りつぶし", onChange })); });
};
const btn = () => host.querySelector('[data-testid="roi-row-fill"]') as HTMLButtonElement;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("FillToggle", () => {
  it("OFF から押すと ON になり true で呼ぶ。もう一度で false", async () => {
    const f = vi.fn();
    await render(false, f);
    expect(btn().getAttribute("aria-pressed")).toBe("false");
    await act(async () => { btn().click(); });
    expect(btn().getAttribute("aria-pressed")).toBe("true");
    expect(f).toHaveBeenLastCalledWith(true);
    await act(async () => { btn().click(); });
    expect(f).toHaveBeenLastCalledWith(false);
  });
  it("ON が初期値なら ON で出て、押すと false", async () => {
    const f = vi.fn();
    await render(true, f);
    expect(btn().getAttribute("aria-pressed")).toBe("true");
    await act(async () => { btn().click(); });
    expect(f).toHaveBeenCalledWith(false);
  });
  it("外の値が変わると追従する（呼び出しはしない）", async () => {
    const f = vi.fn();
    await render(false, f);
    await render(true, f);
    expect(btn().getAttribute("aria-pressed")).toBe("true");
    expect(f).not.toHaveBeenCalled();
  });
});
