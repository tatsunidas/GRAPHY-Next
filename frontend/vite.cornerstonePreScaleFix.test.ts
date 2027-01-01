/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { applyJpegLosslessSignedFix, applyPixelRepresentationFix, applyPreScaleFloatFix, applyScaledMinMaxFix, applySetPixelDataTypeFix, cornerstonePreScaleFix } from "./vite.cornerstonePreScaleFix";
import getPixelDataTypeFromMinMax from "./node_modules/@cornerstonejs/dicom-image-loader/dist/esm/shared/getPixelDataTypeFromMinMax.js";

const SRC = fs.readFileSync(
  path.resolve(__dirname, "node_modules/@cornerstonejs/dicom-image-loader/dist/esm/decodeImageFrameWorker.js"),
  "utf8",
);

/** ソース中の関数 1 つ（次の `function` の直前まで）を取り出す。 */
function fn(code: string, name: string): string {
  const i = code.indexOf(`function ${name}(`);
  if (i < 0) throw new Error(`${name} が無い`);
  const j = code.indexOf("\nfunction ", i + 1);
  return code.slice(i, j < 0 ? undefined : j);
}

/** 当てた後の `_handlePreScaleSetup` を、本物の周辺関数と組んで実行できる形にする。 */
function build(code: string) {
  const body = ["_validateScalingParameters", "_calculateScaledMinMax", "_getDefaultPixelDataArray", "_handlePreScaleSetup"]
    .map((n) => fn(code, n)).join("\n");
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  return new Function("getPixelDataTypeFromMinMax", `${body}\nreturn _handlePreScaleSetup;`)(getPixelDataTypeFromMinMax) as
    (options: unknown, min: number, max: number, frame: { pixelData: ArrayLike<number> & { length: number } }) => ArrayLike<number>;
}

const opts = (p: Record<string, unknown>) => ({ preScale: { scalingParameters: { rescaleSlope: 1, rescaleIntercept: 0, ...p } } });

describe("applyPreScaleFloatFix", () => {
  const fixed = applyPreScaleFloatFix(SRC);
  const before = build(SRC);
  const after = build(fixed);

  it("置換は 1 回だけ当たり、当てたあとも JS として読める", () => {
    expect(fixed).not.toBe(SRC);
    expect(fixed.split("GRAPHY patch").length - 1).toBe(1);
    expect(() => build(fixed)).not.toThrow();
  });

  it("【再現】修正前: slope 0.5 で最小・最大が整数だと Uint16Array になり、694.5 が切り捨てられる", () => {
    const frame = { pixelData: Uint16Array.from([200, 1389, 2200]) }; // ×0.5 = 100, 694.5, 1100
    const a = before(opts({ rescaleSlope: 0.5 }), 200, 2200, frame);
    expect(a).toBeInstanceOf(Uint16Array);
  });

  it("修正後: 係数に小数があれば Float32Array（694.5 が残る材料になる）", () => {
    const frame = { pixelData: Uint16Array.from([200, 1389, 2200]) };
    const a = after(opts({ rescaleSlope: 0.5 }), 200, 2200, frame);
    expect(a).toBeInstanceOf(Float32Array);
    expect(Array.from(a)).toEqual([200, 1389, 2200]); // 元の整数値がそのまま入り、スケールはこの後に掛かる
  });

  it("【再現】修正前: 入力が float32 で係数が整数でも、最小・最大が整数だと Uint16Array になり、4272.8 が切り捨てられる", () => {
    const frame = { pixelData: Float32Array.from([4000, 4272.7998046875, 16000]) };
    const a = before(opts({}), 4000, 16000, frame);
    expect(a).toBeInstanceOf(Uint16Array);
    expect(Array.from(a)).toEqual([4000, 4272, 16000]);
  });

  it("【再現】修正前: 両端が 0 と 1 の float の確率マップが、Uint8Array で 0 と 1 の 2 値になる", () => {
    const frame = { pixelData: Float32Array.from([0, 0.37, 1]) };
    const a = before(opts({}), 0, 1, frame);
    expect(a).toBeInstanceOf(Uint8Array);
    expect(Array.from(a)).toEqual([0, 0, 1]);
  });

  it("修正後: 入力が float32 なら、係数が整数でも Float32Array で、小数が残る", () => {
    const f1 = after(opts({}), 4000, 16000, { pixelData: Float32Array.from([4000, 4272.7998046875, 16000]) });
    expect(f1).toBeInstanceOf(Float32Array);
    expect(Array.from(f1)).toEqual([4000, 4272.7998046875, 16000]);
    const f2 = after(opts({}), 0, 1, { pixelData: Float32Array.from([0, 0.37, 1]) });
    expect(f2).toBeInstanceOf(Float32Array);
    expect(f2[1]).toBeCloseTo(0.37, 6);
  });

  it("【負例】係数が全部整数（CT: slope 1・intercept −1024）なら修正前と同じ型のまま", () => {
    const frame = { pixelData: Uint16Array.from([0, 1024, 3000]) };
    const o = opts({ rescaleSlope: 1, rescaleIntercept: -1024 });
    const a = before(o, 0, 3000, frame);
    const b = after(o, 0, 3000, frame);
    expect(b.constructor).toBe(a.constructor);
    expect(b).toBeInstanceOf(Int16Array);
  });

  it("【負例】整数の入力（Uint16・係数は整数）は修正前と同じ型のまま。float 入力の修正が整数の画像に波及しない", () => {
    const frame = { pixelData: Uint16Array.from([0, 100, 255]) };
    const a = before(opts({}), 0, 255, frame);
    const b = after(opts({}), 0, 255, frame);
    expect(b.constructor).toBe(a.constructor);
    expect(b).toBeInstanceOf(Uint8Array);
  });

  it("SUV 係数（小数）があるときも Float32Array", () => {
    const frame = { pixelData: Uint16Array.from([0, 10]) };
    const a = after({ preScale: { scalingParameters: { rescaleSlope: 1, rescaleIntercept: 0, modality: "PT", suvbw: 0.00037 } } },
      0, 10, frame);
    expect(a).toBeInstanceOf(Float32Array);
  });

  it("【負例】置換対象が無い・2 個ある入力では throw する（版が変わったことに気づける）", () => {
    expect(() => applyPreScaleFloatFix("function other() {}")).toThrow(/置換対象が 0 個/);
    expect(() => applyPreScaleFloatFix(SRC + "\n" + SRC)).toThrow(/置換対象が 2 個/);
  });
});

const SET_SRC = fs.readFileSync(
  path.resolve(__dirname, "node_modules/@cornerstonejs/dicom-image-loader/dist/esm/imageLoader/setPixelDataType.js"),
  "utf8",
);

/** 当てた後の `setPixelDataType` を、本物の `getPixelDataTypeFromMinMax` と組んで実行できる形にする。 */
function buildSetType(code: string) {
  const i = code.indexOf("function setPixelDataType(");
  const body = code.slice(i, code.indexOf("\nexport default"));
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  return new Function("getPixelDataTypeFromMinMax", `${body}\nreturn setPixelDataType;`)(getPixelDataTypeFromMinMax) as
    (frame: { pixelData: ArrayLike<number>; smallestPixelValue: number; largestPixelValue: number }) => void;
}

describe("applySetPixelDataTypeFix（デコード後にメインスレッドで型を決め直す 2 か所目）", () => {
  const fixed = applySetPixelDataTypeFix(SET_SRC);
  const before = buildSetType(SET_SRC);
  const after = buildSetType(fixed);
  // ワーカーが返した、スケール済みの Float32Array（最小 100・最大 1100 は整数、間に 694.5）
  const scaled = () => ({ pixelData: Float32Array.from([100, 694.5, 1100]), smallestPixelValue: 100, largestPixelValue: 1100 });

  it("【再現】修正前: Float32Array を Uint16Array に作り直し、694.5 が 694 に切り捨てられる", () => {
    const f = scaled();
    before(f);
    expect(f.pixelData).toBeInstanceOf(Uint16Array);
    expect(Array.from(f.pixelData)).toEqual([100, 694, 1100]);
  });

  it("修正後: Float32Array のまま、694.5 が残る", () => {
    const f = scaled();
    after(f);
    expect(f.pixelData).toBeInstanceOf(Float32Array);
    expect(Array.from(f.pixelData)).toEqual([100, 694.5, 1100]);
  });

  it("【負例】整数のデータは修正前と同じ型になる（Uint16 / Int16）", () => {
    for (const [data, min, max] of [[Uint16Array.from([0, 1024, 3000]), 0, 3000], [Int16Array.from([-5, 10]), -5, 10]] as const) {
      const a = { pixelData: data, smallestPixelValue: min, largestPixelValue: max };
      const b = { pixelData: data, smallestPixelValue: min, largestPixelValue: max };
      before(a);
      after(b);
      expect(b.pixelData.constructor).toBe(a.pixelData.constructor);
    }
  });

  it("【負例】置換対象が無い入力では throw する", () => {
    expect(() => applySetPixelDataTypeFix("function other() {}")).toThrow(/setPixelDataType\.js の置換対象が 0 個/);
  });
});

describe("applyScaledMinMaxFix（負の slope で最小・最大が入れ替わる）", () => {
  const fixed = applyScaledMinMaxFix(SRC);
  const load = (code: string) => {
    const names = ["_calculateScaledMinMax", ...(code.includes("_graphyScaledEnds") ? ["_graphyScaledEnds"] : [])];
    const body = [...names, "_validateScalingParameters", "_getDefaultPixelDataArray", "_handlePreScaleSetup"]
      .map((n) => fn(code, n)).join("\n");
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    return new Function("getPixelDataTypeFromMinMax", `${body}\nreturn { minMax: _calculateScaledMinMax, setup: _handlePreScaleSetup };`)(getPixelDataTypeFromMinMax) as {
      minMax: (min: number, max: number, p: Record<string, unknown>) => { min: number; max: number };
      setup: (o: unknown, min: number, max: number, f: { pixelData: Uint16Array }) => ArrayLike<number> & { [i: number]: number };
    };
  };
  const before = load(SRC);
  const after = load(fixed);
  const negative = { rescaleSlope: -1, rescaleIntercept: 1000 };

  it("【再現】修正前: 最小 > 最大になり、Uint8Array が選ばれる", () => {
    expect(before.minMax(0, 1000, negative)).toEqual({ min: 1000, max: 0 });
    expect(before.setup({ preScale: { scalingParameters: negative } }, 0, 1000, { pixelData: Uint16Array.from([0, 100, 1000]) })).toBeInstanceOf(Uint8Array);
  });

  it("修正後: 最小 ≤ 最大で、値が収まる型になる", () => {
    expect(after.minMax(0, 1000, negative)).toEqual({ min: 0, max: 1000 });
    const a = after.setup({ preScale: { scalingParameters: negative } }, 0, 1000, { pixelData: Uint16Array.from([0, 100, 1000]) });
    expect(a).toBeInstanceOf(Uint16Array);
    expect(Array.from(a)).toEqual([0, 100, 1000]);
  });

  it("SUV（PT）と線量（RTDOSE）の係数が負でも順が保たれる。正の係数は修正前と同じ", () => {
    expect(after.minMax(0, 10, { modality: "PT", suvbw: -2, rescaleSlope: 1, rescaleIntercept: 0 })).toEqual({ min: -20, max: -0 });
    expect(after.minMax(0, 10, { modality: "RTDOSE", doseGridScaling: -0.5 })).toEqual({ min: -5, max: -0 });
    const p = { rescaleSlope: 2, rescaleIntercept: -1024 };
    expect(after.minMax(0, 100, p)).toEqual(before.minMax(0, 100, p));
  });

  it("ビルドのプラグインは、ワーカーの 2 つの修正を両方当てる", () => {
    const transform = cornerstonePreScaleFix().transform as (code: string, id: string) => { code: string } | null;
    const out = transform(SRC, "/x/node_modules/@cornerstonejs/dicom-image-loader/dist/esm/decodeImageFrameWorker.js")!.code;
    expect(out).toContain("_graphyScaledEnds");
    expect(out).toContain("hasFloatScaling");
    expect(transform("x", "/x/other.js")).toBeNull();
  });
});

describe("applyPixelRepresentationFix（符号はデータセットの Pixel Representation で決める）", () => {
  const fixed = applyPixelRepresentationFix(SRC);
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const apply = new Function(`${fn(fixed, "_graphyPixelRepresentation")}\nreturn _graphyPixelRepresentation;`)() as
    (frame: Record<string, unknown>, transferSyntax: string, dcShift?: number) => void;
  const run = (pixelData: ArrayBufferView, pixelRepresentation: number, transferSyntax: string, samplesPerPixel = 1) => {
    const frame = { pixelData, pixelRepresentation, samplesPerPixel };
    apply(frame, transferSyntax);
    return frame.pixelData as Int8Array;
  };
  const bytes = () => Uint8Array.from([0, 127, 128, 255]);

  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const unsigned = new Function(`${fn(fixed, "_graphyUnsignedCodestream")}\nreturn _graphyUnsignedCodestream;`)() as
    (frame: { samplesPerPixel: number }, transferSyntax: string, data: Uint8Array) => { data: Uint8Array; dcShift: number } | null;

  it("置換は 3 か所に 1 回ずつ当たる。置換対象が無い・2 個なら throw する", () => {
    expect(fixed.split("GRAPHY patch").length - 1).toBe(3);
    expect(() => applyPixelRepresentationFix("function other() {}")).toThrow(/置換対象が 0 個/);
    expect(() => applyPixelRepresentationFix(SRC + "\n" + SRC)).toThrow(/置換対象が 2 個/);
  });

  it("符号付き 8 bit（非圧縮・Deflate・Big Endian・RLE・JPEG 2000・HTJ2K）は Int8Array になる", () => {
    for (const ts of ["", ".1", ".2", ".1.99", ".5", ".4.90", ".4.91", ".4.201", ".4.202", ".4.203"].map((s) => `1.2.840.10008.1.2${s}`)) {
      const out = run(bytes(), 1, ts);
      expect(out, ts).toBeInstanceOf(Int8Array);
      expect(Array.from(out), ts).toEqual([0, 127, -128, -1]);
    }
  });

  it("バッファの途中から始まる配列も、同じ範囲を読み替える", () => {
    const all = Uint8Array.from([9, 255, 128, 9]);
    expect(Array.from(run(all.subarray(1, 3), 1, "1.2.840.10008.1.2.1"))).toEqual([-1, -128]);
  });

  it("符号なしの印の 16 bit の JPEG 2000 は、符号付きのデータセットなら Int16Array になる", () => {
    const out = run(Uint16Array.from([63536, 65535, 1000]), 1, "1.2.840.10008.1.2.4.90");
    expect(out).toBeInstanceOf(Int16Array);
    expect(Array.from(out)).toEqual([-2000, -1, 1000]);
  });

  it("符号付きの印の圧縮データは、符号なしのデータセットなら符号なしになる", () => {
    const out = run(Int16Array.from([0, 1000, -25536, -1]), 0, "1.2.840.10008.1.2.4.90");
    expect(out).toBeInstanceOf(Uint16Array);
    expect(Array.from(out)).toEqual([0, 1000, 40000, 65535]);
  });

  /** SOC と SIZ の先頭だけの、長さ 50 の圧縮データもどき。 */
  const codestream = (ssiz: number) => {
    const b = new Uint8Array(50);
    b.set([0xff, 0x4f, 0xff, 0x51], 2);
    b[44] = ssiz;
    return b;
  };

  it("8 bit 以下で符号付きの印の JPEG 2000 / HTJ2K は、印を外した写しと引く値を返す（元の配列は変えない）", () => {
    for (const [ssiz, dcShift] of [[0x87, 128], [0x86, 64]]) {
      for (const ts of ["4.90", "4.91", "4.201", "4.202", "4.203"]) {
        const data = codestream(ssiz);
        const out = unsigned({ samplesPerPixel: 1 }, `1.2.840.10008.1.2.${ts}`, data)!;
        expect(out.dcShift).toBe(dcShift);
        expect(out.data[44]).toBe(ssiz & 0x7f);
        expect(data[44]).toBe(ssiz);
      }
    }
  });

  it("【負例】符号なしの印・9 bit 以上・カラー・他の転送構文・SIZ が無いデータは null", () => {
    const j2k = "1.2.840.10008.1.2.4.90";
    expect(unsigned({ samplesPerPixel: 1 }, j2k, codestream(0x07))).toBeNull();
    expect(unsigned({ samplesPerPixel: 1 }, j2k, codestream(0x8f))).toBeNull();
    expect(unsigned({ samplesPerPixel: 3 }, j2k, codestream(0x87))).toBeNull();
    expect(unsigned({ samplesPerPixel: 1 }, "1.2.840.10008.1.2.4.80", codestream(0x87))).toBeNull();
    expect(unsigned({ samplesPerPixel: 1 }, j2k, new Uint8Array(50))).toBeNull();
  });

  it("印を外して復号した値は、引く値を戻すと符号付きになる", () => {
    const frame = { pixelData: Uint8Array.from([0, 127, 128, 255]), pixelRepresentation: 1, samplesPerPixel: 1 };
    apply(frame, "1.2.840.10008.1.2.4.90", 128);
    expect(frame.pixelData).toBeInstanceOf(Int8Array);
    expect(Array.from(frame.pixelData)).toEqual([-128, -1, 0, 127]);
  });

  it("【負例】符号なし・符号付き 16 bit・カラー・対象外の転送構文は、配列をそのまま返す", () => {
    const cases: [ArrayBufferView, number, string, number?][] = [
      [bytes(), 0, "1.2.840.10008.1.2.1"],
      [Int16Array.from([-1]), 1, "1.2.840.10008.1.2.1"],
      [Uint16Array.from([1]), 0, "1.2.840.10008.1.2.4.90"],
      [bytes(), 1, "1.2.840.10008.1.2.1", 3],
      [bytes(), 1, "1.2.840.10008.1.2.4.50"],
      [bytes(), 1, "1.2.840.10008.1.2.4.70"],
    ];
    for (const [data, pr, ts, spp] of cases) expect(run(data, pr, ts, spp)).toBe(data);
  });
});

const JPEGLL_PATH = "node_modules/@cornerstonejs/dicom-image-loader/dist/esm/shared/decoders/decodeJPEGLossless.js";
const JPEGLL_SRC = fs.readFileSync(path.resolve(__dirname, JPEGLL_PATH), "utf8");

describe("applyJpegLosslessSignedFix（JPEG Lossless の 8 bit は 1 標本 1 バイトで返る）", () => {
  const fixed = applyJpegLosslessSignedFix(JPEGLL_SRC);
  /** 本物の `decodeJPEGLossless` を、指定のバイト列を返す偽の復号器と組んで実行する。 */
  const decode = async (code: string, bytes: number[], bitsAllocated: number, pixelRepresentation: number) => {
    const body = code.slice(code.indexOf("async function decodeJPEGLossless("), code.indexOf("export default"));
    const local = { DecoderClass: class { decode() { return Uint8Array.from(bytes); } } };
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    const run = new Function("initialize", "local", `${body}\nreturn decodeJPEGLossless;`)(async () => {}, local) as
      (frame: Record<string, unknown>, data: Uint8Array) => Promise<{ pixelData: ArrayLike<number> }>;
    return (await run({ bitsAllocated, pixelRepresentation }, new Uint8Array(1))).pixelData;
  };

  it("【再現】修正前: 符号付き 8 bit は 2 画素が 1 値になり、画素数が奇数なら例外", async () => {
    const a = await decode(JPEGLL_SRC, [128, 255, 0, 127], 8, 1);
    expect(a).toBeInstanceOf(Int16Array);
    expect(a.length).toBe(2);
    await expect(decode(JPEGLL_SRC, [128, 255, 0], 8, 1)).rejects.toThrow(RangeError);
  });

  it("修正後: 符号付き 8 bit は Int8Array で、画素数が奇数でも 1 画素 1 値", async () => {
    const a = await decode(fixed, [128, 255, 0, 127, 192], 8, 1);
    expect(a).toBeInstanceOf(Int8Array);
    expect(Array.from(a)).toEqual([-128, -1, 0, 127, -64]);
  });

  it("【負例】符号なし 8 bit・16 bit と、符号付き 16 bit は修正前と同じ型と値", async () => {
    for (const [ba, pr] of [[8, 0], [16, 0], [16, 1]]) {
      const a = await decode(JPEGLL_SRC, [128, 255, 0, 127], ba, pr);
      const b = await decode(fixed, [128, 255, 0, 127], ba, pr);
      expect(b.constructor).toBe(a.constructor);
      expect(Array.from(b)).toEqual(Array.from(a));
    }
  });

  it("ビルドのプラグインがこの部品に当て、置換対象が無ければ throw する", () => {
    const transform = cornerstonePreScaleFix().transform as (code: string, id: string) => { code: string } | null;
    expect(transform(JPEGLL_SRC, `/x/${JPEGLL_PATH}`)!.code).toBe(fixed);
    expect(() => applyJpegLosslessSignedFix("function other() {}")).toThrow(/decodeJPEGLossless\.js の置換対象が 0 個/);
  });
});
