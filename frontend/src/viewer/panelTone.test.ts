import { beforeAll, describe, expect, it, vi } from "vitest";
import { toImageData } from "./fusionEngine";
import { isGrayLut } from "./grayLut";
import { renderPanelSlice, computePanelLayout, volumeCenterWorld } from "./orthoMpr";
import type { ResliceVolume } from "./reslice";
import type { ToneRender } from "./toneCurve";

const lut = { firstValueMapped: 0, bitsPerEntry: 8, values: Uint16Array.from({ length: 8 }, (_, i) => i * i) };
const vol: ResliceVolume = {
  data: Int16Array.from([0, 1, 2, 3, 4, 5, 6, 7, 0, 1, 2, 3, 4, 5, 6, 7]),
  dimensions: [8, 1, 2],
  spacing: [1, 1, 1],
  origin: [0, 0, 0],
  direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
  airValue: 0,
};
const row = (tone: ToneRender | null) => {
  const layout = computePanelLayout(vol, "axial");
  const rgba = renderPanelSlice(vol, layout, volumeCenterWorld(vol), { center: 4, width: 8 }, "nearest", tone);
  return Array.from({ length: layout.widthPx }, (_, x) => rgba[x * 4]);
};

describe("断面の階調", () => {
  it("指定が無ければ線形（中心 ± 幅/2・切り捨て）", () => {
    expect(row(null)).toEqual([0, 1, 2, 3, 4, 5, 6, 7].map((v) => Math.floor((v / 8) * 255)));
  });
  it("SIGMOID は式の値", () => {
    expect(row({ kind: "sigmoid" })).toEqual([0, 1, 2, 3, 4, 5, 6, 7].map((v) => Math.floor(255 / (1 + Math.exp((-4 * (v - 4)) / 8)))));
  });
  it("VOI LUT は表の値（窓は使わない）", () => {
    expect(row({ kind: "voilut", lut })).toEqual([0, 1, 4, 9, 16, 25, 36, 49]);
  });
});

describe("融合の前景の階調", () => {
  beforeAll(() => {
    vi.stubGlobal("ImageData", class { constructor(public data: Uint8ClampedArray) {} });
  });
  // 8 は線形で背景扱いにならない値。0 は窓の下端。
  const values = Float32Array.from([0, 2, 4, 6, NaN]);
  const px = (tone: ToneRender | null) => {
    const d = toImageData(values, 5, 1, 4, 8, null, tone).data;
    return Array.from({ length: 5 }, (_, i) => [d[i * 4], d[i * 4 + 3]]);
  };
  it("透明にするかは線形の値で決め、明るさは階調", () => {
    // SIGMOID は窓の下端でも 0 にならないが、透明のまま。
    expect(px({ kind: "sigmoid" })).toEqual([[0, 0], ...[2, 4, 6].map((v) => [Math.round(255 / (1 + Math.exp((-4 * (v - 4)) / 8))), 255]), [0, 0]]);
    // 表の値が小さくても、線形で信号のある画素は不透明。
    expect(px({ kind: "voilut", lut })).toEqual([[0, 0], [4, 255], [16, 255], [36, 255], [0, 0]]);
  });
  it("指定が無ければ線形のまま", () => {
    expect(px(null)).toEqual([[0, 0], [64, 255], [128, 255], [191, 255], [0, 0]]);
  });
  it("色の表が灰色の傾きかを見分ける", () => {
    const ramp = Array.from({ length: 256 }, (_, i) => i);
    expect(isGrayLut({ r: ramp, g: ramp, b: ramp })).toBe(true);
    expect(isGrayLut({ r: ramp, g: ramp, b: ramp.map(() => 0) })).toBe(false);
  });
});
