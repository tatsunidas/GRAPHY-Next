import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ loaded: false, voi: {} as Record<string, unknown>, fn: "LINEAR", lut: null as unknown }));

vi.mock("@cornerstonejs/core", () => ({
  imageLoader: { loadAndCacheImage: async () => { state.loaded = true; } },
  // 読み込む前の画像は、窓の情報も無い。
  metaData: { get: () => (state.loaded ? state.voi : undefined) },
}));
vi.mock("./voiLut", () => ({ voiLutOf: () => (state.loaded ? state.lut : null), headerVoiFunction: () => (state.loaded ? state.fn : "LINEAR") }));

import { panelToneOf, toneAfterWindowChange } from "./seriesTone";

const lut = { firstValueMapped: 10, bitsPerEntry: 8, values: new Uint16Array(21) };

describe("panelToneOf", () => {
  beforeEach(() => Object.assign(state, { loaded: false, voi: {}, fn: "LINEAR", lut: null }));
  it("線形は null", async () => {
    state.voi = { windowCenter: 40, windowWidth: 400 };
    expect(await panelToneOf(["a"])).toBeNull();
  });
  it("未読込の画像でも、窓と表の両方があれば窓（線形）", async () => {
    state.voi = { windowCenter: 40, windowWidth: 400 };
    state.lut = lut;
    expect(await panelToneOf(["a"])).toBeNull();
  });
  it("表だけなら表の区間を窓にする", async () => {
    state.lut = lut;
    expect(await panelToneOf(["a"])).toEqual({ tone: { kind: "voilut", lut }, window: { center: 20, width: 20 } });
  });
  it("SIGMOID は DICOM の窓", async () => {
    state.fn = "SIGMOID";
    state.voi = { windowCenter: [128, 1], windowWidth: [64, 2] };
    expect(await panelToneOf(["a"])).toEqual({ tone: { kind: "sigmoid" }, window: { center: 128, width: 64 } });
  });
  it("窓を変えると VOI LUT だけが線形になる", () => {
    expect(toneAfterWindowChange({ kind: "voilut", lut })).toBeNull();
    expect(toneAfterWindowChange({ kind: "sigmoid" })).toEqual({ kind: "sigmoid" });
    expect(toneAfterWindowChange(null)).toBeNull();
  });
});
