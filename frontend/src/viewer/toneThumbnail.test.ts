import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  modality: "CT",
  color: false,
  voi: {} as Record<string, unknown>,
  lut: null as null | { firstValueMapped: number; bitsPerEntry: number; values: Uint16Array },
  fn: "LINEAR",
  pixels: [0, 1, 2, 3] as number[] | Float32Array,
  drawn: null as null | Uint8ClampedArray,
}));

vi.mock("@cornerstonejs/core", () => ({
  imageLoader: { loadAndCacheImage: async () => ({ color: state.color, columns: 4, rows: 1, getPixelData: () => state.pixels, invert: false, windowCenter: 1.5, windowWidth: 3 }) },
  metaData: { get: (type: string) => (type === "generalSeriesModule" ? { modality: state.modality } : state.voi) },
}));
vi.mock("./pixelCalibration", () => ({ getModalityCalibration: () => ({ scale: 1, offset: 0 }) }));
vi.mock("./voiLut", () => ({ voiLutOf: () => state.lut, headerVoiFunction: () => state.fn }));
vi.mock("../print/printKeyImages", () => ({
  grayscaleRgba: (_p: unknown, n: number, a: unknown) => {
    state.drawn = new Uint8ClampedArray(n * 4);
    (state as { args?: unknown }).args = a;
    return state.drawn;
  },
}));

import { drawToneImage } from "./toneThumbnail";

const canvas = () => {
  const ctx = { putImageData: vi.fn(), drawImage: vi.fn() };
  return { width: 44, height: 44, style: {} as Record<string, string>, getContext: () => ctx } as unknown as HTMLCanvasElement;
};

describe("drawToneImage", () => {
  beforeEach(() => {
    Object.assign(state, { modality: "CT", color: false, voi: {}, lut: null, fn: "LINEAR", pixels: [0, 1, 2, 3], drawn: null });
    vi.stubGlobal("ImageData", class { constructor(public data: unknown) {} });
    vi.stubGlobal("devicePixelRatio", 1);
    vi.stubGlobal("document", { createElement: () => canvas() });
  });
  const lut = { firstValueMapped: 0, bitsPerEntry: 8, values: new Uint16Array([0, 10, 20, 30]) };

  it("線形の画像は描かない", async () => {
    state.voi = { windowCenter: 2, windowWidth: 4 };
    expect(await drawToneImage(canvas(), "a")).toBe(false);
    expect(state.drawn).toBeNull();
  });
  it("窓と表の両方があれば窓（描かない）", async () => {
    state.voi = { windowCenter: 2, windowWidth: 4 };
    state.lut = lut;
    expect(await drawToneImage(canvas(), "a")).toBe(false);
  });
  it("SIGMOID の画像を描き、幅を画像の縦横比にする", async () => {
    state.voi = { windowCenter: 2, windowWidth: 4 };
    state.fn = "SIGMOID";
    const c = canvas();
    expect(await drawToneImage(c, "a")).toBe(true);
    expect((state as { args?: unknown }).args).toMatchObject({ sigmoid: true, center: 2, width: 4, lut: null });
    expect(c.width).toBe(176);
  });
  it("窓の無い VOI LUT の画像を表で描く", async () => {
    state.lut = lut;
    expect(await drawToneImage(canvas(), "a")).toBe(true);
    expect((state as { args?: unknown }).args).toMatchObject({ lut, sigmoid: false });
  });
  it("小数の画素は、指定があれば線形でも読み込んだ画像の窓で描く", async () => {
    state.pixels = new Float32Array([0, 1, 2, 3]);
    expect(await drawToneImage(canvas(), "a")).toBe(false);
    expect(await drawToneImage(canvas(), "a", { float: true })).toBe(true);
    expect((state as { args?: unknown }).args).toMatchObject({ center: 1.5, width: 3, sigmoid: false, lut: null });
  });
  it("指定があっても整数の線形の画像は描かない", async () => {
    expect(await drawToneImage(canvas(), "a", { float: true })).toBe(false);
  });
  it.each([["PT", false], ["CT", true]])("PT（%s）とカラーは従来の描き方", async (modality, color) => {
    Object.assign(state, { modality, color, lut });
    expect(await drawToneImage(canvas(), "a")).toBe(false);
  });
});
