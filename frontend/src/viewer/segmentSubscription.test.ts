/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SEGMENT_NOTIFY_MS, subscribeSegmentChanges } from "./segmentSubscription";

describe("subscribeSegmentChanges", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("続けて来た変更は 1 回にまとめ、解除後は呼ばない", () => {
    const target = new EventTarget();
    let meta: () => void = () => undefined;
    const offMeta = vi.fn();
    const listener = vi.fn();
    const off = subscribeSegmentChanges(target, ["data", undefined, "removed"], (l) => { meta = l; return offMeta; }, listener);
    for (let i = 0; i < 5; i++) target.dispatchEvent(new Event("data"));
    meta();
    expect(listener).not.toHaveBeenCalled();
    vi.advanceTimersByTime(SEGMENT_NOTIFY_MS);
    expect(listener).toHaveBeenCalledTimes(1);
    target.dispatchEvent(new Event("removed"));
    vi.advanceTimersByTime(SEGMENT_NOTIFY_MS);
    expect(listener).toHaveBeenCalledTimes(2);
    target.dispatchEvent(new Event("data"));
    off();
    target.dispatchEvent(new Event("data"));
    vi.advanceTimersByTime(SEGMENT_NOTIFY_MS * 3);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(offMeta).toHaveBeenCalled();
  });

  it("受け手の例外で止まらない", () => {
    const target = new EventTarget();
    const listener = vi.fn(() => { throw new Error("x"); });
    subscribeSegmentChanges(target, ["data"], () => () => undefined, listener);
    target.dispatchEvent(new Event("data"));
    expect(() => vi.advanceTimersByTime(SEGMENT_NOTIFY_MS)).not.toThrow();
  });
});
