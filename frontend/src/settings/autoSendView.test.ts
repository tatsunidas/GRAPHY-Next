import { describe, expect, it } from "vitest";
import { needsNotice, noticeSignature, type AutoSendStatus } from "./autoSendView";

const base: AutoSendStatus = { aeTitle: "PACS", enabled: true, pending: 0, rejected: 0, stalled: false, lastError: null, lastSentAt: 0 };

describe("autoSendView", () => {
  it("積んだ直後の正常な待ち（滞留でも拒否でもない）は知らせない", () => {
    expect(needsNotice({ ...base, pending: 3 })).toBe(false);
  });
  it("滞留・拒否のどちらでも知らせる", () => {
    expect(needsNotice({ ...base, pending: 2, stalled: true })).toBe(true);
    expect(needsNotice({ ...base, rejected: 1 })).toBe(true);
  });
  it("オフのとき・状態が無いときは知らせない", () => {
    expect(needsNotice({ ...base, enabled: false, rejected: 2, stalled: true })).toBe(false);
    expect(needsNotice(null)).toBe(false);
  });
  it("件数か送信先が変われば署名が変わる（閉じた後にまた出す）", () => {
    expect(noticeSignature(base)).not.toBe(noticeSignature({ ...base, pending: 1 }));
    expect(noticeSignature(base)).not.toBe(noticeSignature({ ...base, aeTitle: "X" }));
    expect(noticeSignature(base)).toBe(noticeSignature({ ...base }));
  });
});
