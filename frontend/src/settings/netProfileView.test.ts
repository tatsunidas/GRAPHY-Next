/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";
import { inputOf, isDefaultNet, netProblems, NET_LIMITS, profileOf } from "./netProfileView";

describe("netProfileView", () => {
  it("空欄は既定のまま（問題なし・保存しない）", () => {
    expect(netProblems({})).toEqual([]);
    expect(netProblems({ connectTimeoutMs: " ", retries: "" })).toEqual([]);
    expect(profileOf({ connectTimeoutMs: "" })).toBeNull();
    expect(isDefaultNet(null)).toBe(true);
    expect(isDefaultNet({})).toBe(true);
  });

  it("範囲の境界（内側は通り、外側は項目名で返す）", () => {
    const L = NET_LIMITS;
    expect(netProblems({
      connectTimeoutMs: String(L.connectTimeoutMs.min), responseTimeoutMs: String(L.responseTimeoutMs.max),
      maxPduLength: String(L.maxPduLength.min), retries: String(L.retries.max),
    })).toEqual([]);
    expect(netProblems({
      connectTimeoutMs: String(L.connectTimeoutMs.min - 1), responseTimeoutMs: String(L.responseTimeoutMs.max + 1),
      maxPduLength: "10", retries: "6",
    })).toEqual(["connectTimeoutMs", "responseTimeoutMs", "maxPduLength", "retries"]);
  });

  it("整数でない入力は範囲外として扱う", () => {
    expect(netProblems({ retries: "1.5" })).toEqual(["retries"]);
    expect(netProblems({ retries: "-1" })).toEqual(["retries"]);
    expect(netProblems({ retries: "abc" })).toEqual(["retries"]);
  });

  it("入力から保存する値へ、保存した値から入力へ往復する", () => {
    const n = profileOf({ responseTimeoutMs: "20000", retries: "0" });
    expect(n).toEqual({ responseTimeoutMs: 20000, retries: 0 });
    expect(inputOf(n)).toEqual({ responseTimeoutMs: "20000", retries: "0" });
    expect(isDefaultNet(n)).toBe(false); // retries=0 は「指定あり」
  });
});
