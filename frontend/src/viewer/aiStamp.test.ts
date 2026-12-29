/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";
import { aiStampRects, stampRaster, STAMP_RGB } from "./aiStamp";
import { buildExportBytes, DEFAULT_SELECTION, type ExportInputs, type Raster, type RasterCodec } from "./imageExport";

const yellow = (r: Raster) => {
  let n = 0;
  for (let i = 0; i < r.width * r.height; i++) {
    if (r.channels === 3 && STAMP_RGB.every((v, c) => r.data[i * 3 + c] === v)) n++;
  }
  return n;
};

describe("AI GENERATED の帯", () => {
  it("グレーの画像は RGB にして帯を入れる（入力は変えない）", () => {
    const src: Raster = { data: new Uint8Array(200 * 100).fill(90), width: 200, height: 100, channels: 1 };
    const out = stampRaster(src);
    expect([out.width, out.height, out.channels]).toEqual([200, 100, 3]);
    expect(yellow(out)).toBe(aiStampRects(200).dots.length * aiStampRects(200).dots[0].w ** 2);
    expect(src.data.every((v) => v === 90)).toBe(true);
    // 帯の外は元の値
    expect(out.data[(99 * 200 + 10) * 3]).toBe(90);
  });
  it("小さい画像でもはみ出して壊れない", () => {
    expect(stampRaster({ data: new Uint8Array(8 * 8), width: 8, height: 8, channels: 1 }).data.length).toBe(192);
  });

  const inputs = (content: "pixels" | "values", aiStamp: boolean): ExportInputs => ({
    selection: { ...DEFAULT_SELECTION, content, format: "png", scale: 1 },
    screenUrl: null,
    screenPixelSpacing: null,
    source: {
      kind: "gray", values: new Float32Array(100 * 60), width: 100, height: 60, unit: "HU",
      window: { center: 0, width: 100 }, invert: false, lut: null, tone: null, pixelSpacing: null,
    },
    aiStamp,
  });
  const encoded: Raster[] = [];
  const codec: RasterCodec = {
    encodeRaster: async (r) => {
      encoded.push(r);
      return new Uint8Array();
    },
    dataUrlToJpeg: async () => new Uint8Array(),
    dataUrlToRgb: async () => ({ data: new Uint8Array(), width: 0, height: 0, channels: 3 }),
  };

  it("原寸の書き出しには入り、指定しなければ入らない", async () => {
    await buildExportBytes(inputs("pixels", true), codec);
    await buildExportBytes(inputs("pixels", false), codec);
    expect(yellow(encoded[0])).toBeGreaterThan(0);
    expect(yellow(encoded[1])).toBe(0);
  });
  it("数値のままの書き出しは、画素の値を変えない", async () => {
    const a = await buildExportBytes(inputs("values", true), codec);
    const b = await buildExportBytes(inputs("values", false), codec);
    expect(a.bytes).toEqual(b.bytes);
  });
});
