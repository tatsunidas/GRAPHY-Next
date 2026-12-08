// @vitest-environment jsdom
/* ［輪郭にする］: 押すと変換を呼び、輪郭ができたときだけ元を隠す。 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MaskToContourButton } from "./MaskToContourButton";
import type { MaskToContoursResult } from "../viewer/viewerCommands";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const press = async (result: MaskToContoursResult | null) => {
  const convert = vi.fn(() => result), hideSource = vi.fn();
  await act(async () => { root.render(createElement(MaskToContourButton, { title: "t", convert, hideSource })); });
  await act(async () => { (host.querySelector('[data-testid="mask-to-contour"]') as HTMLButtonElement).click(); });
  return { convert, hideSource };
};

describe("MaskToContourButton", () => {
  it("輪郭ができたら元を隠す", async () => {
    const r = await press({ ok: true, created: 3, slices: 3, holes: 0, failed: 0, uids: [] });
    expect(r.convert).toHaveBeenCalledTimes(1);
    expect(r.hideSource).toHaveBeenCalledTimes(1);
  });
  it.each<[string, MaskToContoursResult | null]>([
    ["0 件", { ok: true, created: 0, slices: 0, holes: 0, failed: 0, uids: [] }],
    ["失敗", { ok: false, reason: "thick-slab" }],
    ["対象を表示するタイルが無い", null],
  ])("%s なら元を隠さない", async (_n, result) => {
    const r = await press(result);
    expect(r.convert).toHaveBeenCalledTimes(1);
    expect(r.hideSource).not.toHaveBeenCalled();
  });
});
