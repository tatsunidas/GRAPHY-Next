import { describe, expect, it } from "vitest";
import { lookupLut, lutIndex, lutOutputRange, parseLut, type LookupTable } from "./lutTable";

const words = (...v: number[]) => new Uint8Array(v.flatMap((x) => [x & 0xff, x >> 8]));
const ok = (r: ReturnType<typeof parseLut>): LookupTable => {
  if (!r.ok) throw new Error(r.error);
  return r.lut;
};

describe("parseLut / lookupLut", () => {
  it("先頭に写す値を引いた位置を引き、範囲外は両端になる", () => {
    const lut = ok(parseLut([4, 10, 16], words(100, 200, 300, 400), false));
    expect([10, 11, 13].map((v) => lookupLut(lut, v))).toEqual([100, 200, 400]);
    expect([0, 9, 14, 65535].map((v) => lookupLut(lut, v))).toEqual([100, 100, 400, 400]);
    expect(lookupLut(lut, NaN)).toBe(100);
    expect(lut.bitsPerEntry).toBe(16);
  });

  it("入力が符号つきなら開始値は負（符号なし・符号つきのどちらで読んだ語でも）", () => {
    for (const first of [0xfffe, -2]) {
      const lut = ok(parseLut([4, first, 16], words(100, 200, 300, 400), true));
      expect(lut.firstValueMapped).toBe(-2);
      expect([-100, -2, -1, 1, 2].map((v) => lookupLut(lut, v))).toEqual([100, 100, 200, 400, 400]);
    }
    expect(ok(parseLut([1, 0xfffe, 16], words(1), false)).firstValueMapped).toBe(65534);
  });

  it("表の中身は、符号つきの入力でも符号なしで読む", () => {
    const lut = ok(parseLut([2, 0, 16], words(40000, 65535), true));
    expect(Array.from(lut.values)).toEqual([40000, 65535]);
  });

  it("項目数 0 は 65536", () => {
    const data = new Uint8Array(131072);
    data[131070] = 0xab;
    data[131071] = 0xcd;
    const lut = ok(parseLut([0, 0, 16], data, false));
    expect(lut.values.length).toBe(65536);
    expect(lookupLut(lut, 65535)).toBe(0xcdab);
  });

  it("8 bit の表は、詰めた byte と 16 bit の語の 2 通り", () => {
    expect(Array.from(ok(parseLut([4, 0, 8], new Uint8Array([1, 2, 3, 200]), false)).values)).toEqual([1, 2, 3, 200]);
    // 奇数個の詰め方は 1 byte の埋めが付く
    expect(Array.from(ok(parseLut([3, 0, 8], new Uint8Array([1, 2, 3, 0]), false)).values)).toEqual([1, 2, 3]);
    expect(Array.from(ok(parseLut([4, 0, 8], words(1, 2, 3, 200), false)).values)).toEqual([1, 2, 3, 200]);
    // 語の上位 byte は読まない
    expect(Array.from(ok(parseLut([2, 0, 8], words(0x0101, 0xff02), false)).values)).toEqual([1, 2]);
    expect(Array.from(ok(parseLut([1, 0, 8], words(7), false)).values)).toEqual([7]);
  });

  it("壊れた宣言・表データ無し・長さ不足は表にしない", () => {
    const data = words(1, 2);
    expect(parseLut(null, data, false)).toEqual({ ok: false, error: "descriptor" });
    expect(parseLut([2, 0], data, false)).toEqual({ ok: false, error: "descriptor" });
    expect(parseLut([2, undefined, 16], data, false)).toEqual({ ok: false, error: "descriptor" });
    expect(parseLut([2, 0, 7], data, false)).toEqual({ ok: false, error: "descriptor" });
    expect(parseLut([2, 0, 17], data, false)).toEqual({ ok: false, error: "descriptor" });
    expect(parseLut([2, 0, 16], null, false)).toEqual({ ok: false, error: "noData" });
    expect(parseLut([2, 0, 16], new Uint8Array(0), false)).toEqual({ ok: false, error: "noData" });
    expect(parseLut([4, 0, 16], words(1, 2), false)).toEqual({ ok: false, error: "shortData" });
    expect(parseLut([4, 0, 8], new Uint8Array(3), false)).toEqual({ ok: false, error: "shortData" });
  });

  it("lutIndex は常に表の中", () => {
    expect([-1e9, -1, 0, 3, 4, 1e9].map((v) => lutIndex(0, 4, v))).toEqual([0, 0, 0, 3, 3, 3]);
  });
});

describe("lutOutputRange", () => {
  const lut = ok(parseLut([4, 10, 16], words(100, 200, 300, 400), false));
  it("区間の出力値。ほかの入力と区別できないときは null", () => {
    // 10 より前の入力は先頭の項目になるが、区間の上端が 10（先頭の項目）で、区間の外の表の値は重ならない
    expect(lutOutputRange(lut, 0, 10)).toEqual({ lo: 100, hi: 100 });
    expect(lutOutputRange(lut, 13, 2000)).toEqual({ lo: 400, hi: 400 });
    expect(lutOutputRange(lut, 11, 12)).toEqual({ lo: 200, hi: 300 });
    // 0 は先頭の項目（100）になり、10 も 100 → 区別できない
    expect(lutOutputRange(lut, 0, 0)).toBeNull();
    expect(lutOutputRange(lut, 5, 4)).toBeNull();
    const flat = ok(parseLut([3, 0, 16], words(5, 5, 9), false));
    expect(lutOutputRange(flat, 0, 0)).toBeNull();
  });
});
