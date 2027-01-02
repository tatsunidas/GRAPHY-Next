// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// ゲスト閲覧の知らせの煙テスト。ログインとデスクトップ版のリンクが出ること、
// リンク先が表示言語で切り替わること、✕ で閉じることを通す。
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { I18nProvider } from "./i18n/i18n";
import { GuestNotice } from "./GuestNotice";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: Root;
const q = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const mount = () => act(() => root.render(createElement(I18nProvider, null, createElement(GuestNotice))));

beforeEach(() => {
  localStorage.clear();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.clear();
});

describe("GuestNotice", () => {
  it("日本語で、ログインとデスクトップ版のリンクを出す", () => {
    localStorage.setItem("graphy.locale", "ja");
    mount();
    expect(q("guest-login-link")?.getAttribute("href")).toBe("/login?next=/");
    const a = q("guest-desktop-link");
    expect(a?.textContent).toBe("デスクトップ版（無料）");
    expect(a?.getAttribute("href")).toBe("https://graphy.vis-ionary.com/next/download/");
    expect(a?.getAttribute("target")).toBe("_blank");
    expect(a?.getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("英語では、英語のダウンロードページへ向ける", () => {
    localStorage.setItem("graphy.locale", "en");
    mount();
    const a = q("guest-desktop-link");
    expect(a?.textContent).toBe("Desktop app (free)");
    expect(a?.getAttribute("href")).toBe("https://graphy.vis-ionary.com/en/next/download/");
  });

  it("✕ で閉じる", () => {
    mount();
    expect(q("guest-notice")).not.toBeNull();
    act(() => q("guest-notice-close")!.click());
    expect(q("guest-notice")).toBeNull();
  });
});
