import { describe, expect, it } from "vitest";
import type { FacilityNotice } from "../settings/facilityView";
import { activeNotices, formatNoticeTime, isDismissed, nextBoundary, sanitizeNotices } from "./noticeView";
import { NOTICE_COLORS } from "./NoticeBanner";

const n = (id: string, over: Partial<FacilityNotice> = {}): FacilityNotice => ({ id, severity: "maintenance", title: id, body: null, startMs: 1000, endMs: 2000, forced: false, links: [], ...over });
const ids = (now: number, list: FacilityNotice[]) => activeNotices(now, list).map((x) => x.id);

describe("掲示の判定", () => {
  it("開始を含み、終了を含まない", () => {
    const l = [n("a")];
    expect(ids(999, l)).toEqual([]);
    expect(ids(1000, l)).toEqual(["a"]);
    expect(ids(1999, l)).toEqual(["a"]);
    expect(ids(2000, l)).toEqual([]);
  });

  it("forced は時間枠の外でも出る。外せば出ない", () => {
    expect(ids(5000, [n("a", { forced: true })])).toEqual(["a"]);
    expect(ids(5000, [n("a")])).toEqual([]);
  });

  it("重いものから、同じ重さなら開始の新しい順", () => {
    const l = [n("i", { severity: "info" }), n("m-old", { startMs: 100 }), n("o", { severity: "outage" }), n("m-new", { startMs: 900 })];
    expect(ids(1500, l)).toEqual(["o", "m-new", "m-old", "i"]);
  });

  it("次の境界", () => {
    const l = [n("a"), n("b", { startMs: 1500, endMs: 3000 })];
    expect(nextBoundary(0, l)).toBe(1000);
    expect(nextBoundary(1000, l)).toBe(1500);
    expect(nextBoundary(2500, l)).toBe(3000);
    expect(nextBoundary(3000, l)).toBeNull();
  });

  it("形の違うものと安全でないリンクは捨てる", () => {
    const got = sanitizeNotices([
      { ...n("ok"), links: [{ title: "http", url: "http://a.example/" }, { title: "js", url: "javascript:alert(1)" }, { title: "ok", url: "https://a.example/" }] },
      { ...n("no-time"), startMs: null },
      { ...n("sev"), severity: "loud" },
    ]);
    expect(got.map((x) => x.id)).toEqual(["ok"]);
    expect(got[0].links.map((l) => l.title)).toEqual(["ok"]);
  });

  it("閉じられるのは info だけ。終了が変われば出し直す", () => {
    const info = n("a", { severity: "info" });
    expect(isDismissed(info, { a: 2000 })).toBe(true);
    expect(isDismissed(info, { a: 1999 })).toBe(false);
    expect(isDismissed(n("a", { severity: "outage" }), { a: 2000 })).toBe(false);
  });

  it("時刻にはオフセットを併記する", () => {
    expect(formatNoticeTime(Date.now())).toMatch(/\d\d:\d\d.* \(UTC[+-]\d+(:\d\d)?\)$/);
  });

  it("帯の色は白字との比が 4.5 以上", () => {
    const lum = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    for (const c of Object.values(NOTICE_COLORS)) expect(1.05 / (lum(c) + 0.05), c).toBeGreaterThan(4.5);
  });
});
