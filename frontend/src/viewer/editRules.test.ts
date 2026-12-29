import { describe, expect, it } from "vitest";
import { DEFAULT_RULES, inValueRange, isDefaultRules, mayWrite, type EditRules } from "./editRules";

const write = (o: Partial<{ existing: number; next: number; locked: number[]; value: number; inArea: boolean }>, r: Partial<EditRules> = {}) =>
  mayWrite({
    existing: o.existing ?? 0,
    next: o.next ?? 1,
    isLocked: (s) => (o.locked ?? []).includes(s),
    value: () => o.value ?? 0,
    inArea: () => o.inArea ?? true,
    rules: { ...DEFAULT_RULES, ...r },
  });

describe("editRules", () => {
  it("既定ではどこでも書ける", () => {
    expect(write({})).toBe(true);
    expect(write({ existing: 1, next: 0 })).toBe(true);
    expect(isDefaultRules(DEFAULT_RULES)).toBe(true);
  });
  it("ロックした番号の画素は、塗りでも消しでも変わらない。ロックした番号では塗れない", () => {
    expect(write({ existing: 2, next: 1, locked: [2] })).toBe(false);
    expect(write({ existing: 2, next: 0, locked: [2] })).toBe(false);
    expect(write({ existing: 0, next: 2, locked: [2] })).toBe(false);
    expect(write({ existing: 1, next: 0, locked: [2] })).toBe(true);
  });
  it("値の範囲は両端を含み、片側だけでも使える", () => {
    const r = { useRange: true, lower: -200, upper: 200 };
    expect([-201, -200, 200, 201].map((v) => inValueRange(v, r))).toEqual([false, true, true, false]);
    expect(inValueRange(1000, { useRange: true, lower: 100, upper: null })).toBe(true);
    expect(write({ value: 800 }, r)).toBe(false);
    expect(write({ value: 800 }, { ...r, useRange: false })).toBe(true);
    expect(isDefaultRules({ ...DEFAULT_RULES, useRange: true })).toBe(true); // 上下限が空なら何も絞らない
    expect(isDefaultRules({ ...DEFAULT_RULES, ...r })).toBe(false);
  });
  it("範囲の ROI を使うときは、内側だけ書ける", () => {
    expect(write({ inArea: false }, { area: "selected" })).toBe(false);
    expect(write({ inArea: false })).toBe(true);
  });
});
