import { describe, expect, it } from "vitest";
import { colorPixelProblem, isEightBitTable, paletteEntryBytes, type ColorPixelHeader } from "./colorPixelRules";

const h = (o: Partial<ColorPixelHeader>): ColorPixelHeader => ({
  photometric: "YBR_FULL_422", rows: 64, columns: 64, samplesPerPixel: 3, bitsAllocated: 8, frames: 1, pixelBytes: 8192, ...o,
});
const palette = (entries: number, bytes: number) => ({ entries: [entries, entries, entries], bytes: [bytes, bytes, bytes], segmented: false });
const pal = (o: Partial<ColorPixelHeader>) => h({ photometric: "PALETTE COLOR", samplesPerPixel: 1, pixelBytes: 4096, palette: palette(256, 512), ...o });

describe("colorPixelProblem", () => {
  it("4:2:2 は 1 画素 2 バイトちょうどだけ通す（奇数の行数も）", () => {
    expect(colorPixelProblem(h({}))).toBeNull();
    expect(colorPixelProblem(h({ rows: 63, pixelBytes: 63 * 64 * 2 }))).toBeNull();
    expect(colorPixelProblem(h({ frames: 3, pixelBytes: 3 * 8192 }))).toBeNull();
    expect(colorPixelProblem(h({ pixelBytes: 10000 }))).toEqual({ code: "length", actual: 10000, expected: 8192 });
    expect(colorPixelProblem(h({ pixelBytes: 8000 }))).toEqual({ code: "length", actual: 8000, expected: 8192 });
  });

  it("4:2:2 の横が奇数、非圧縮の部分サンプリングは断る", () => {
    expect(colorPixelProblem(h({ columns: 65, pixelBytes: 64 * 65 * 2 }))).toEqual({ code: "oddColumns" });
    expect(colorPixelProblem(h({ photometric: "YBR_PARTIAL_422" }))).toEqual({ code: "unsupported" });
    expect(colorPixelProblem(h({ photometric: "YBR_PARTIAL_420" }))).toEqual({ code: "unsupported" });
  });

  it("圧縮データとモノクロには何も言わない", () => {
    expect(colorPixelProblem(h({ pixelBytes: undefined }))).toBeNull();
    expect(colorPixelProblem(h({ photometric: "YBR_PARTIAL_420", pixelBytes: undefined }))).toBeNull();
    expect(colorPixelProblem(h({ photometric: "MONOCHROME2", samplesPerPixel: 1, pixelBytes: 1 }))).toBeNull();
  });

  it("RGB は短いときだけ断る（後ろに余りがあるものは今までどおり出す）", () => {
    const rgb = { photometric: "RGB", pixelBytes: 64 * 64 * 3 };
    expect(colorPixelProblem(h(rgb))).toBeNull();
    expect(colorPixelProblem(h({ ...rgb, pixelBytes: rgb.pixelBytes + 100 }))).toBeNull();
    expect(colorPixelProblem(h({ ...rgb, pixelBytes: 100 }))).toEqual({ code: "length", actual: 100, expected: 12288 });
  });

  it("色の表: 足りない・分割形式・長さが合わない・画素が短い", () => {
    expect(colorPixelProblem(pal({}))).toBeNull();
    expect(colorPixelProblem(pal({ pixelBytes: undefined }))).toBeNull();
    const missing = { entries: [4, 4, 4], bytes: [8, 8, undefined], segmented: false };
    expect(colorPixelProblem(pal({ palette: missing }))).toEqual({ code: "paletteMissing" });
    expect(colorPixelProblem(pal({ palette: { ...missing, segmented: true } }))).toEqual({ code: "paletteSegmented" });
    expect(colorPixelProblem(pal({ palette: palette(11, 16) }))).toEqual({ code: "paletteLength", entries: 11, actual: 16 });
    expect(colorPixelProblem(pal({ pixelBytes: 10 }))).toEqual({ code: "length", actual: 10, expected: 4096 });
  });
});

describe("色の表の幅", () => {
  it("長さから 1 エントリのバイト数を決める（奇数エントリの 8 bit は詰めが 1 バイト）", () => {
    expect(paletteEntryBytes(256, 256)).toBe(1);
    expect(paletteEntryBytes(5, 6)).toBe(1);
    expect(paletteEntryBytes(256, 512)).toBe(2);
    expect(paletteEntryBytes(256, 300)).toBeNull();
    expect(paletteEntryBytes(6, 7)).toBeNull();
  });

  it("3 色すべてが 255 以下のときだけ 8 bit の値とみなす", () => {
    expect(isEightBitTable([[0, 255], [0, 1], [3, 4]])).toBe(true);
    expect(isEightBitTable([[0, 0], [0, 65535], [0, 0]])).toBe(false);
  });
});
