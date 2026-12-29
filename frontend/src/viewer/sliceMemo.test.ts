import { describe, expect, it } from "vitest";
import { SliceMemo } from "./sliceMemo";

describe("SliceMemo", () => {
  it("内容が同じなら計算し直さず、1 画素でも変われば計算し直す", () => {
    const memo = new SliceMemo<number>();
    const owner = {};
    const data = new Uint8Array(16);
    let calls = 0;
    const sum = () => memo.get(owner, data, "1", () => (calls++, data.reduce((a, b) => a + b, 0)));
    expect([sum(), sum(), calls]).toEqual([0, 0, 1]);
    data[15] = 1; // 通知なしに書き換えても気づく
    expect([sum(), sum(), calls]).toEqual([1, 1, 2]);
    data[15] = 0;
    expect([sum(), calls]).toEqual([0, 3]);
  });

  it("条件（番号）ごとに結果を分け、画素が変われば全部捨てる", () => {
    const memo = new SliceMemo<string>();
    const owner = {};
    const data = new Uint8Array([1, 2]);
    expect(memo.get(owner, data, "1", () => "a")).toBe("a");
    expect(memo.get(owner, data, "2", () => "b")).toBe("b");
    expect(memo.get(owner, data, "1", () => "x")).toBe("a");
    data[0] = 9;
    expect(memo.get(owner, data, "2", () => "c")).toBe("c");
  });
});
