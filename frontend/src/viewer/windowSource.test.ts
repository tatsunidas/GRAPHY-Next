import { describe, expect, it, vi } from "vitest";
import {
  getWindowSource,
  setWindowSource,
  WINDOW_SOURCE_EVENT,
  windowSourceLabelKey,
  type WindowOrigin,
} from "./windowSource";
import ja from "../i18n/ja/wlSource";
import en from "../i18n/en/wlSource";

const ORIGINS: WindowOrigin[] = ["header", "computed", "user", "sync", "plugin"];

describe("要素ごとの出自", () => {
  it("置いたものを読み、変わったときだけ知らせる", () => {
    const el = new EventTarget();
    const seen = vi.fn();
    el.addEventListener(WINDOW_SOURCE_EVENT, (e) => seen((e as CustomEvent).detail));
    expect(getWindowSource(el)).toBeNull();
    setWindowSource(el, { origin: "header" });
    setWindowSource(el, { origin: "header" });
    setWindowSource(el, { origin: "computed" });
    setWindowSource(el, { origin: "computed", reason: "no-overlap" });
    expect(seen).toHaveBeenCalledTimes(3);
    expect(getWindowSource(el)).toEqual({ origin: "computed", reason: "no-overlap" });
  });
  it("要素が無ければ何もしない。イベントを持たない対象でも覚える", () => {
    setWindowSource(null, { origin: "user" });
    expect(getWindowSource(null)).toBeNull();
    const plain = {};
    setWindowSource(plain, { origin: "user" });
    expect(getWindowSource(plain)).toEqual({ origin: "user" });
  });
});

describe("windowSourceLabelKey", () => {
  it("全部の出自と理由に、日本語と英語の名前がある", () => {
    const keys = [
      ...ORIGINS.map((origin) => windowSourceLabelKey({ origin })),
      windowSourceLabelKey({ origin: "computed", reason: "no-overlap" }),
      windowSourceLabelKey({ origin: "computed", reason: "collapsed" }),
    ];
    for (const k of keys) {
      expect(ja[k], k).toBeTruthy();
      expect(en[k], k).toBeTruthy();
    }
  });
});
