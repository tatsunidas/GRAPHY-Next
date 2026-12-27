import { describe, expect, it, vi } from "vitest";

import type { LookupTable } from "./lutTable";
import { TileTone, type ToneImage, type ToneViewport } from "./tileTone";

const lut: LookupTable = { firstValueMapped: 0, bitsPerEntry: 8, values: Uint16Array.from([0, 100, 255]) };

function setup(image: Partial<ToneImage> = {}, props: Record<string, unknown> = {}) {
  const img: ToneImage = { fn: "LINEAR", hasLut: !!image.lut, hasWindow: true, locked: false, lut: null, ...image };
  const state: Record<string, unknown> = { voiRange: { lower: -160, upper: 240 }, VOILUTFunction: "LINEAR", ...props };
  let cfun: unknown = "linear-fn";
  const vp: ToneViewport = {
    getProperties: () => ({ ...state }),
    setProperties: vi.fn((p: Record<string, unknown>) => void Object.assign(state, p)),
    setVOI: vi.fn((range) => {
      state.voiRange = range;
      cfun = "linear-fn";
    }),
    getDefaultActor: () => ({ actor: { getProperty: () => ({ getRGBTransferFunction: () => cfun, setRGBTransferFunction: (_: number, f: unknown) => { cfun = f; }, setUseLookupTableScalarRange: () => {} }) } }),
    render: vi.fn(),
  };
  const current = { img };
  const invert = vi.fn();
  const tone = new TileTone({ viewport: () => vp, image: () => current.img, onChange: () => {}, createFunction: (n) => ["table", n.length], invertFunction: invert });
  return { tone, vp, state, current, invert, cfun: () => cfun };
}

describe("TileTone", () => {
  it("線形で足りる画像には何もしない", () => {
    const { tone, vp } = setup();
    tone.apply();
    expect(vp.setProperties).not.toHaveBeenCalled();
    expect(vp.setVOI).not.toHaveBeenCalled();
    expect(tone.render()).toBeNull();
  });
  it("SIGMOID の画像と線形の選択を往復しても窓は同じ", () => {
    const { tone, state } = setup({ fn: "SIGMOID" }, { voiRange: { lower: -160, upper: 239 }, VOILUTFunction: "SIGMOID" });
    tone.adopt("sigmoid");
    tone.apply();
    expect(tone.tone).toBe("sigmoid");
    expect(state.voiRange).toEqual({ lower: -160, upper: 239 });
    tone.setChoice("linear");
    expect(state.VOILUTFunction).toBe("LINEAR");
    expect(state.voiRange).toEqual({ lower: -160, upper: 240 });
    tone.setChoice("dicom");
    expect(state.VOILUTFunction).toBe("SIGMOID");
    expect(state.voiRange).toEqual({ lower: -160, upper: 239 });
    expect(tone.render()).toEqual({ kind: "sigmoid" });
  });
  it("画像を替えて描画部品が階調を戻しても当て直す", () => {
    const { tone, state } = setup();
    tone.setChoice("sigmoid");
    Object.assign(state, { VOILUTFunction: "LINEAR" });
    tone.apply();
    expect(state.VOILUTFunction).toBe("SIGMOID");
  });
  it("表しか無い画像は表が既定。窓を変えると線形", () => {
    const { tone, state, cfun } = setup({ lut, hasLut: true, hasWindow: false });
    tone.apply();
    expect(tone.tone).toBe("voilut");
    expect(state.voiRange).toEqual({ lower: 0, upper: 2 });
    expect(cfun()).toEqual(["table", 12]);
    expect(tone.render()).toEqual({ kind: "voilut", lut });
    tone.onVoiModified(); // 範囲が同じ知らせでは変わらない
    expect(tone.tone).toBe("voilut");
    state.voiRange = { lower: 0, upper: 50 };
    tone.onVoiModified();
    expect(tone.tone).toBe("linear");
    expect(tone.choice).toBe("linear");
    expect(state.voiRange).toEqual({ lower: 0, upper: 50 });
    expect(cfun()).toBe("linear-fn");
  });
  it("表を手で選んで戻すと、元の窓に戻る", () => {
    const { tone, state } = setup({ lut, hasLut: true });
    tone.setChoice("voilut");
    expect(state.voiRange).toEqual({ lower: 0, upper: 2 });
    tone.setChoice("dicom");
    expect(state.voiRange).toEqual({ lower: -160, upper: 240 });
  });
  it("反転中は表の色関数も反転する", () => {
    const { tone, invert } = setup({ lut, hasLut: true, hasWindow: false }, { invert: true });
    tone.apply();
    expect(invert).toHaveBeenCalledWith(["table", 12]);
  });
  it("固定中（カラー LUT など）は線形に戻し、選択は保つ", () => {
    const s = setup({ fn: "SIGMOID" }, { VOILUTFunction: "SIGMOID", voiRange: { lower: -160, upper: 239 } });
    s.tone.adopt("sigmoid");
    s.current.img = { ...s.current.img, locked: true };
    s.state.colormap = { name: "hot" };
    s.tone.apply();
    expect(s.tone.tone).toBe("linear");
    expect(s.state.VOILUTFunction).toBe("LINEAR");
    expect(s.tone.state().locked).toBe(true);
    expect(s.tone.choice).toBe("dicom");
  });
  it("控えた状態に戻す（表の表示から線形の控えへ）", () => {
    const { tone, state, cfun } = setup({ lut, hasLut: true, hasWindow: false });
    tone.apply();
    tone.restore({ choice: "linear", tone: "linear", presented: null }, { lower: 1, upper: 9 });
    expect(tone.tone).toBe("linear");
    expect(state.voiRange).toEqual({ lower: 1, upper: 9 });
    expect(cfun()).toBe("linear-fn");
  });

  const sigmoid = { hasWindow: true, fn: "SIGMOID", lut: null } as const;

  it("表示状態の SIGMOID は画像の指定の代わりになり、画像を替えても保ち、外すと戻る", () => {
    const { tone, state } = setup();
    tone.present(sigmoid);
    expect(tone.tone).toBe("sigmoid");
    expect(tone.state().dicom).toBe("sigmoid");
    Object.assign(state, { VOILUTFunction: "LINEAR" }); // 描画部品が画像の値へ戻す
    tone.apply();
    expect(state.VOILUTFunction).toBe("SIGMOID");
    tone.present(null);
    expect(tone.tone).toBe("linear");
    expect(state.VOILUTFunction).toBe("LINEAR");
    expect(state.voiRange).toEqual({ lower: -160, upper: 240 });
  });
  it("表示状態の表は、窓を持つ画像でも当たる。外すと元の窓", () => {
    const { tone, state, cfun } = setup();
    tone.present({ hasWindow: false, fn: "LINEAR", lut });
    expect(tone.tone).toBe("voilut");
    expect(cfun()).toEqual(["table", 12]);
    expect(tone.render()).toEqual({ kind: "voilut", lut });
    tone.present(null);
    expect(tone.tone).toBe("linear");
    expect(state.voiRange).toEqual({ lower: -160, upper: 240 });
    expect(cfun()).toBe("linear-fn");
    expect(tone.state().hasLut).toBe(false);
  });
  it("表示状態の線形の窓は、SIGMOID の画像を線形にする", () => {
    const { tone, state } = setup({ fn: "SIGMOID" }, { VOILUTFunction: "SIGMOID" });
    tone.adopt("sigmoid");
    tone.present({ hasWindow: true, fn: "LINEAR", lut: null });
    expect(tone.tone).toBe("linear");
    expect(state.VOILUTFunction).toBe("LINEAR");
  });
  it("固定中（DSA など）は指定を当てず、固定が解けると当たる", () => {
    const { tone, current, state } = setup({ locked: true });
    tone.present(sigmoid);
    expect(tone.tone).toBe("linear");
    expect(state.VOILUTFunction).toBe("LINEAR");
    current.img = { ...current.img, locked: false };
    tone.apply();
    expect(tone.tone).toBe("sigmoid");
  });
  it("控えた状態に戻すと、指定も戻る", () => {
    const { tone, state } = setup();
    const before = tone.snapshot();
    tone.present(sigmoid);
    tone.restore(before, { lower: -160, upper: 240 });
    expect(tone.tone).toBe("linear");
    expect(state.VOILUTFunction).toBe("LINEAR");
  });
});
