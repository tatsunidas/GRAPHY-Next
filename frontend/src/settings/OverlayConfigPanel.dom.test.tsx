// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 「画像オーバーレイ」設定パネルの DOM の煙テスト。タグ名の問い合わせ（fetchTagInfo）は偽物で渡す。
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../api", () => ({
  fetchTagInfo: vi.fn(async (tag: string) => ({ keyword: tag === "00180060" ? "KVP" : "X", vr: "DS" })),
  fetchTagDictionary: vi.fn(async () => [
    { tag: "00180060", keyword: "KVP", vr: "DS" },
    { tag: "00181151", keyword: "XRayTubeCurrent", vr: "IS" },
  ]),
}));
import { fetchTagInfo } from "../api";

import { I18nProvider } from "../i18n/i18n";
import { OverlayConfigPanel } from "./OverlayConfigPanel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const q = <T extends HTMLElement>(id: string): T => host.querySelector(`[data-testid="${id}"]`) as T;
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 10)); });
/** React の制御入力へ値を入れる（value のセッタを通して input イベントを送る）。 */
async function type(el: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await flush();
}
const stored = () => JSON.parse(localStorage.getItem("graphy.overlayConfig.v2") ?? "null");

beforeEach(async () => {
  localStorage.clear();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root.render(createElement(I18nProvider, null, createElement(OverlayConfigPanel))));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("OverlayConfigPanel: 文字サイズ", () => {
  it("既定は空欄（既定 12px）。入れると保存され、タグを編集しても文字サイズは消えない", async () => {
    expect(q<HTMLInputElement>("overlay-font-size").value).toBe("");
    await type(q<HTMLInputElement>("overlay-font-size"), "20");
    expect(stored().fontSize).toBe(20);
    await type(q<HTMLInputElement>("overlay-tag-topLeft-0"), "00180060");
    expect(stored().fontSize).toBe(20);
  });

  it("範囲外・空は既定へ戻る（保存に fontSize が無い）", async () => {
    await type(q<HTMLInputElement>("overlay-font-size"), "20");
    await type(q<HTMLInputElement>("overlay-font-size"), "99");
    expect(stored().fontSize).toBeUndefined();
    await type(q<HTMLInputElement>("overlay-font-size"), "20");
    await type(q<HTMLInputElement>("overlay-font-size"), "");
    expect(stored().fontSize).toBeUndefined();
  });
});

describe("OverlayConfigPanel", () => {
  it("既定のまま開くと共通の 4 隅（左上 1 行目は PatientName）が出る。専用のチェックは出ない", () => {
    expect(q<HTMLInputElement>("overlay-tag-topLeft-0").value).toBe("00100010");
    expect(q("overlay-modality-enable")).toBeNull();
  });

  it("CT を選び専用をオン→タグと見出しを入れると、保存に byModality.CT と label が入り、共通は変わらない", async () => {
    const sel = q<HTMLSelectElement>("overlay-target");
    await act(async () => {
      sel.value = "CT";
      sel.dispatchEvent(new Event("change", { bubbles: true }));
    });
    // オンにする前は共通を読み取り専用で見せる
    expect(q<HTMLInputElement>("overlay-tag-topLeft-0").readOnly).toBe(true);
    await act(async () => { q<HTMLInputElement>("overlay-modality-enable").click(); });
    expect(q<HTMLInputElement>("overlay-tag-topLeft-0").readOnly).toBe(false);
    await type(q("overlay-tag-topLeft-0"), "0018,0060");
    await type(q("overlay-label-topLeft-0"), "kV");
    const s = stored();
    expect(s.enabled.CT).toBe(true);
    expect(s.byModality.CT.topLeft[0]).toMatchObject({ tag: "00180060", label: "kV", keyword: "KVP" });
    expect(s.default.topLeft[0].tag).toBe("00100010");
    expect(q("overlay-customized").textContent).toContain("CT");
  });

  it("オフにしても専用の内容は残り、オンに戻すと復帰する。リセットで全部消える", async () => {
    const sel = q<HTMLSelectElement>("overlay-target");
    await act(async () => { sel.value = "MR"; sel.dispatchEvent(new Event("change", { bubbles: true })); });
    await act(async () => { q<HTMLInputElement>("overlay-modality-enable").click(); });
    await type(q("overlay-label-topLeft-0"), "名");
    await act(async () => { q<HTMLInputElement>("overlay-modality-enable").click(); });
    expect(stored().enabled.MR).toBe(false);
    expect(stored().byModality.MR.topLeft[0].label).toBe("名");
    await act(async () => { q<HTMLInputElement>("overlay-modality-enable").click(); });
    expect(q<HTMLInputElement>("overlay-label-topLeft-0").value).toBe("名");
    await act(async () => { q<HTMLButtonElement>("overlay-reset").click(); });
    expect(localStorage.getItem("graphy.overlayConfig.v2")).toBeNull();
    expect(q<HTMLSelectElement>("overlay-target").value).toBe("");
  });

  it("［🔍］でタグを検索して選ぶと、タグ・名前・VR が入り保存される（名前の問い合わせは不要）。名前は全文が出る", async () => {
    vi.mocked(fetchTagInfo).mockClear();
    await act(async () => { q<HTMLButtonElement>("overlay-tag-pick-topLeft-2").click(); });
    await flush();
    await type(q("overlay-tag-search"), "tubecur");
    await act(async () => { q<HTMLButtonElement>("overlay-tag-result-00181151").click(); });
    await flush();
    expect(q("overlay-tag-picker")).toBeNull(); // 選んだら閉じる
    expect(q<HTMLInputElement>("overlay-tag-topLeft-2").value).toBe("00181151");
    expect(q("overlay-keyword-topLeft-2").textContent).toContain("XRayTubeCurrent");
    expect(stored().default.topLeft[2]).toMatchObject({ tag: "00181151", keyword: "XRayTubeCurrent", vr: "IS" });
    expect(fetchTagInfo).not.toHaveBeenCalled();
  });

  it("専用が無効なモダリティ（読み取り専用）では［🔍］を押せない（負例）", async () => {
    const sel = q<HTMLSelectElement>("overlay-target");
    await act(async () => { sel.value = "CT"; sel.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(q<HTMLButtonElement>("overlay-tag-pick-topLeft-0").disabled).toBe(true);
    await act(async () => { q<HTMLInputElement>("overlay-modality-enable").click(); });
    expect(q<HTMLButtonElement>("overlay-tag-pick-topLeft-0").disabled).toBe(false);
  });
});
