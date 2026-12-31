/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";
import { isValidRange, selectByValueRange } from "./maskValueRange";

const slice = (labels: number[], values: number[] | null) => ({ labels, values });

describe("selectByValueRange", () => {
  const inputs = [slice([1, 1, 1, 0], [0, 200, 200, 200]), slice([1, 0, 1, 1], [200, 200, 0, -50])];

  it("端を含み、塗りの外は選ばない", () => {
    const r = selectByValueRange(inputs, 200, null);
    expect(r).toMatchObject({ ok: true, selected: 3, total: 6 });
    if (r.ok) expect(r.slices.map((s) => Array.from(s))).toEqual([[0, 1, 1, 0], [1, 0, 0, 0]]);
    expect(selectByValueRange(inputs, 200.0001, null)).toMatchObject({ ok: true, selected: 0 });
    expect(selectByValueRange(inputs, -50, 0)).toMatchObject({ ok: true, selected: 3 });
    expect(selectByValueRange(inputs, null, -50)).toMatchObject({ ok: true, selected: 1 });
  });

  it("セグメントを指定するとその塗りだけ", () => {
    expect(selectByValueRange([slice([1, 2, 2], [5, 5, 5])], 0, 10, 2)).toMatchObject({ ok: true, selected: 2, total: 2 });
  });

  it("余白を除く指定と、有限でない値", () => {
    const s = [{ labels: [1, 1, 1], values: [-2000, NaN, 10], padding: { lo: -2000, hi: -2000 } }];
    expect(selectByValueRange(s, null, 100)).toMatchObject({ ok: true, selected: 2, total: 3 });
    expect(selectByValueRange(s, null, 100, undefined, true)).toMatchObject({ ok: true, selected: 1, total: 3 });
  });

  it("範囲の誤り・値の欠け・空の塗りは結果を作らない", () => {
    for (const [lo, hi] of [[null, null], [1, 0], [NaN, null], [null, Infinity]] as const) expect(isValidRange(lo, hi)).toBe(false);
    expect(selectByValueRange(inputs, 1, 0)).toEqual({ ok: false, reason: "range" });
    expect(selectByValueRange([...inputs, slice([1], null)], 0, null)).toEqual({ ok: false, reason: "missing-values" });
    expect(selectByValueRange([slice([0, 0], null)], 0, null)).toEqual({ ok: false, reason: "empty-mask" });
  });
});
