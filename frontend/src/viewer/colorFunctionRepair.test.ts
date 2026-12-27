/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it, vi } from "vitest";

import { isColorFunctionUsable, repairColorFunction, type RepairableViewport } from "./colorFunctionRepair";

function fake(props: Record<string, unknown> | undefined, tfRange: number[] | null) {
  const tf = tfRange ? { getRange: () => tfRange } : null;
  const vp = {
    getProperties: () => props,
    getTransferFunction: () => tf,
    setVOI: vi.fn(),
    setProperties: vi.fn(),
  } satisfies RepairableViewport;
  return { vp, invert: vi.fn() };
}

describe("isColorFunctionUsable", () => {
  it("幅があれば使える。潰れた・NaN・無限大は使えない", () => {
    expect(isColorFunctionUsable({ getRange: () => [0, 1] })).toBe(true);
    expect(isColorFunctionUsable({ getRange: () => [1, 1] })).toBe(false);
    expect(isColorFunctionUsable({ getRange: () => [NaN, NaN] })).toBe(false);
    expect(isColorFunctionUsable({ getRange: () => [0, Infinity] })).toBe(false);
  });
});

describe("repairColorFunction", () => {
  it("範囲も色関数も正しければ何もしない", () => {
    const { vp, invert } = fake({ voiRange: { lower: 0, upper: 1 } }, [0, 1]);
    expect(repairColorFunction(vp, invert)).toBe(false);
    expect(vp.setVOI).not.toHaveBeenCalled();
  });

  it("窓や色関数が読めないときは何もしない", () => {
    for (const { vp, invert } of [fake(undefined, [0, 1]), fake({ voiRange: { lower: NaN, upper: 1 } }, [0, 1]), fake({ voiRange: { lower: 0, upper: 0 } }, null)]) {
      expect(repairColorFunction(vp, invert)).toBe(false);
    }
  });

  it("色関数が壊れていれば、同じ範囲で作り直す（LUT が無ければ当て直さない）", () => {
    const { vp, invert } = fake({ voiRange: { lower: 0, upper: 10 }, invert: true }, [NaN, NaN]);
    expect(repairColorFunction(vp, invert)).toBe(true);
    expect(vp.setVOI).toHaveBeenCalledWith({ lower: 0, upper: 10 }, { suppressEvents: true, forceRecreateLUTFunction: true });
    expect(vp.setProperties).not.toHaveBeenCalled();
    expect(invert).not.toHaveBeenCalled();
  });

  it("潰れた範囲は開いて作り直し、LUT と反転を当て直す", () => {
    const { vp, invert } = fake({ voiRange: { lower: 0, upper: 0 }, colormap: { name: "hot" }, invert: true }, [0, 1]);
    expect(repairColorFunction(vp, invert)).toBe(true);
    expect(vp.setVOI).toHaveBeenCalledWith({ lower: 0, upper: 1 }, { suppressEvents: true, forceRecreateLUTFunction: true });
    expect(vp.setProperties).toHaveBeenCalledWith({ colormap: { name: "hot" } }, true);
    expect(invert).toHaveBeenCalledTimes(1);
  });

  it("反転していなければ LUT だけ当て直す", () => {
    const { vp, invert } = fake({ voiRange: { lower: 1, upper: 0 }, colormap: { name: "hot" }, invert: false }, [0, 1]);
    expect(repairColorFunction(vp, invert)).toBe(true);
    expect(vp.setProperties).toHaveBeenCalledTimes(1);
    expect(invert).not.toHaveBeenCalled();
  });
});
