import { describe, expect, it } from "vitest";
import {
  countPadding,
  dataRangeWithoutPadding,
  isPaddingValue,
  maskPadding,
  paddingValueRange,
  setPixelPaddingReader,
  storedPaddingOf,
  storedPaddingRange,
  type PaddingConversion,
} from "./pixelPadding";

const conv = (over: Partial<PaddingConversion> = {}): PaddingConversion => ({
  preScaled: true, slope: 1, intercept: 0, floatPixels: false, scale: 1, offset: 0, ...over,
});

describe("storedPaddingRange", () => {
  it("Value だけなら 1 つの値、RangeLimit があれば小さい順の区間", () => {
    expect(storedPaddingRange(-2000, undefined)).toEqual({ lo: -2000, hi: -2000 });
    expect(storedPaddingRange(0, 10)).toEqual({ lo: 0, hi: 10 });
    expect(storedPaddingRange(10, 0)).toEqual({ lo: 0, hi: 10 });
  });
  it("Value が無ければ余白の宣言なし（RangeLimit だけでは区間にしない）", () => {
    expect(storedPaddingRange(undefined, 5)).toBeNull();
    expect(storedPaddingRange(null, null)).toBeNull();
    expect(storedPaddingRange(NaN, 5)).toBeNull();
    expect(storedPaddingRange(5, NaN)).toEqual({ lo: 5, hi: 5 });
  });
});

describe("paddingValueRange（格納値 → 読んだ値）", () => {
  it("読み込み時に Rescale を当てた画素", () => {
    expect(paddingValueRange({ lo: 0, hi: 24 }, conv({ intercept: -1024 }))).toEqual({ lo: -1024, hi: -1000 });
  });
  it("負の傾きは並べ直す", () => {
    expect(paddingValueRange({ lo: 0, hi: 10 }, conv({ slope: -2, intercept: 100 }))).toEqual({ lo: 80, hi: 100 });
  });
  it("読み込み時に当てていない画素は、scale・offset だけ", () => {
    expect(paddingValueRange({ lo: 1, hi: 2 }, conv({ preScaled: false, slope: 9, scale: 10, offset: 5 }))).toEqual({ lo: 15, hi: 25 });
  });
  it("小数の画素と同じ丸めになるので、端の値も一致する", () => {
    const px = Float32Array.from([3 * 0.1 + 0.2]);
    const r = paddingValueRange({ lo: 3, hi: 3 }, conv({ slope: 0.1, intercept: 0.2, floatPixels: true }));
    expect(isPaddingValue(Math.fround(px[0]), r)).toBe(true);
  });
});

describe("判定と集計", () => {
  const v = [-2000, -1999, 0, 5, NaN];
  const range = { lo: -2000, hi: -1999 };
  it("両端を含む。宣言が無ければ何も余白にしない", () => {
    expect(v.map((x) => isPaddingValue(x, range))).toEqual([true, true, false, false, false]);
    expect(isPaddingValue(-2000, null)).toBe(false);
  });
  it("除いた数と残った数の和は総数", () => {
    const masked = maskPadding(v, range);
    expect(masked.length).toBe(v.length);
    expect(countPadding(v, range)).toBe(2);
    expect([...masked].filter((x) => !Number.isNaN(x))).toEqual([0, 5]);
    expect(countPadding(v, null)).toBe(0);
  });
  it("値域は余白と非有限を除く", () => {
    expect(dataRangeWithoutPadding(v, range)).toEqual({ lo: 0, hi: 5 });
    expect(dataRangeWithoutPadding(v)).toEqual({ lo: -2000, hi: 5 });
    expect(dataRangeWithoutPadding([NaN, Infinity])).toBeNull();
    expect(dataRangeWithoutPadding([1, 1], { lo: 1, hi: 1 })).toBeNull();
  });
});

describe("タグの読み出し口", () => {
  it("登録した読み出しを使う", () => {
    expect(storedPaddingOf("x")).toBeNull();
    setPixelPaddingReader((id) => (id === "x" ? { lo: 1, hi: 2 } : null));
    expect(storedPaddingOf("x")).toEqual({ lo: 1, hi: 2 });
    setPixelPaddingReader(() => null);
  });
});
