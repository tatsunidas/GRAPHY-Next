// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n/i18n";
import type { FacilityResponse } from "../settings/facilityView";

const opened: string[] = [];
vi.mock("../help/links", () => ({ openExternal: (u: string) => opened.push(u), isSafeExternalUrl: () => true }));

import { NoticeBanner } from "./NoticeBanner";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const T0 = Date.parse("2026-12-01T12:00:00Z");
const notice = (over: Record<string, unknown>) => ({ id: "m", severity: "maintenance", title: "保守", body: "<b>紙で</b>", startMs: T0 + 20_000, endMs: T0 + 40_000, forced: false, links: [{ title: "手順書", url: "https://intra.example.org/downtime" }], ...over });
const res = (...notices: unknown[]) => ({ state: "ok", error: null, errorPath: null, lastReadAt: 1, rev: 1, source: "setting", config: { title: null, updatedAt: null, contact: null, groups: [], notices } }) as unknown as FacilityResponse;

let host: HTMLElement;
let root: Root;
const q = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const render = async (r: FacilityResponse) => act(async () => root.render(createElement(I18nProvider, null, createElement(NoticeBanner, { res: r }))));
const advance = async (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  opened.length = 0;
  localStorage.clear();
  localStorage.setItem("graphy.locale", "ja");
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

describe("NoticeBanner（煙テスト）", () => {
  it("内容が変わらなくても、開始の時刻に出て終了の時刻に消える", async () => {
    await render(res(notice({})));
    expect(q("notice-banner")).toBeNull();
    await advance(19_999);
    expect(q("notice-banner-m")).toBeNull();
    await advance(1);
    expect(q("notice-banner-m")).not.toBeNull();
    await advance(19_999);
    expect(q("notice-banner-m")).not.toBeNull();
    await advance(1);
    expect(q("notice-banner")).toBeNull();
  });

  it("リンクが最初の操作で、設定の URL がそのまま開く。本文は文字として出る", async () => {
    await render(res(notice({ forced: true })));
    expect(host.querySelector("button")!.getAttribute("data-testid")).toBe("notice-banner-link-m");
    await act(async () => q("notice-banner-link-m")!.click());
    expect(opened).toEqual(["https://intra.example.org/downtime"]);
    expect(host.textContent).toContain("<b>紙で</b>");
    expect(host.querySelector("b")).toBeNull();
  });

  it("outage は閉じられない。info は閉じると再表示しない", async () => {
    const both = res(notice({ id: "o", severity: "outage", forced: true }), notice({ id: "i", severity: "info", startMs: T0 - 1, endMs: T0 + 60_000 }));
    await render(both);
    expect(q("notice-banner-close-o")).toBeNull();
    await act(async () => q("notice-banner-close-i")!.click());
    expect(q("notice-banner-i")).toBeNull();
    await act(async () => root.unmount());
    root = createRoot(host);
    await render(both);
    expect(q("notice-banner-i")).toBeNull();
    expect(q("notice-banner-o")).not.toBeNull();
  });
});
