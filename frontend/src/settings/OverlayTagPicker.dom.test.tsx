// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// タグ検索の窓の DOM の煙テスト。辞書（/api/dicom/tags）は偽物で渡す。
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const DICT = [
  { tag: "00180060", keyword: "KVP", vr: "DS" },
  { tag: "00181151", keyword: "XRayTubeCurrent", vr: "IS" },
  { tag: "00100010", keyword: "PatientName", vr: "PN" },
];
let failDict = false;
vi.mock("../api", () => ({
  fetchTagDictionary: vi.fn(async () => {
    if (failDict) throw new Error("boom");
    return DICT;
  }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const q = <T extends HTMLElement>(id: string): T => host.querySelector(`[data-testid="${id}"]`) as T;
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 10)); });
async function type(el: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const key = (el: HTMLElement, k: string) => act(async () => { el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true })); });

async function mount(onPick = vi.fn(), onClose = vi.fn()) {
  // モジュール内の辞書キャッシュを毎回作り直す
  vi.resetModules();
  // i18n も同じ世代のモジュールから取る（別の世代だと Provider の文脈が一致しない）
  const { I18nProvider } = await import("../i18n/i18n");
  const { OverlayTagPicker } = await import("./OverlayTagPicker");
  root = createRoot(host);
  await act(async () => root.render(createElement(I18nProvider, null, createElement(OverlayTagPicker, { onPick, onClose }))));
  await flush();
  return { onPick, onClose };
}

beforeEach(() => {
  failDict = false;
  localStorage.clear();
  host = document.createElement("div");
  document.body.appendChild(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("OverlayTagPicker", () => {
  it("開くと検索欄にフォーカスがあり、辞書の全件（と AGE）が出る", async () => {
    await mount();
    expect(document.activeElement).toBe(q("overlay-tag-search"));
    expect(q("overlay-tag-result-00181151")).not.toBeNull();
    expect(q("overlay-tag-result-AGE")).not.toBeNull();
  });

  it("「tubecur」で XRayTubeCurrent だけに絞れ、クリックで onPick に辞書の項目が渡る", async () => {
    const { onPick } = await mount();
    await type(q("overlay-tag-search"), "tubecur");
    expect(q("overlay-tag-result-00181151")).not.toBeNull();
    expect(q("overlay-tag-result-00180060")).toBeNull(); // 負例: 無関係なタグは出ない
    expect(host.querySelector("mark")?.textContent).toBe("TubeCur"); // 一致箇所が強調される
    await act(async () => { q<HTMLButtonElement>("overlay-tag-result-00181151").click(); });
    expect(onPick).toHaveBeenCalledWith({ tag: "00181151", keyword: "XRayTubeCurrent", vr: "IS" });
  });

  it("Enter で先頭の結果を選び、Esc で閉じる", async () => {
    const { onPick, onClose } = await mount();
    await type(q("overlay-tag-search"), "0018,0060");
    await key(q("overlay-tag-search"), "Enter");
    expect(onPick).toHaveBeenCalledWith({ tag: "00180060", keyword: "KVP", vr: "DS" });
    await key(q("overlay-tag-search"), "Escape");
    expect(onClose).toHaveBeenCalled();
  });

  it("辞書を読めないときはエラーを表示する（窓は閉じず、選択肢は出ない）", async () => {
    failDict = true;
    await mount();
    expect(q("overlay-tag-picker-count").textContent).toMatch(/辞書を読めませんでした|Could not load the dictionary/);
    expect(host.querySelectorAll('[data-testid^="overlay-tag-result-"]')).toHaveLength(0);
  });
});
