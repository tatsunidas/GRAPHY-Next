// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

import type { LookupTable } from "./lutTable";
import { setVolumeTone, volumeToneOf } from "./volumeTone";

const lut: LookupTable = { firstValueMapped: 0, bitsPerEntry: 8, values: Uint16Array.from([0, 100, 255]) };

function viewport() {
  let cfun: any = null;
  class Vp {
    id = "a";
    element = document.createElement("div");
    viewportProperties: { voiRange?: unknown; invert?: boolean } = {};
    original = vi.fn();
    getProperties: () => any;
    constructor() {
      this.getProperties = () => ({ voiRange: { lower: 1, upper: 2 } });
    }
    setVOI(range: unknown) {
      this.original(range);
    }
    getDefaultActor() {
      return { actor: { getProperty: () => ({ setRGBTransferFunction: (_: number, f: unknown) => { cfun = f; } }) } };
    }
    getVolumeId() {
      return "v";
    }
  }
  return { vp: new Vp(), cfun: () => cfun };
}

describe("volumeTone", () => {
  it("SIGMOID: 範囲を丸めずに持ち、外すと元のメソッドに戻る", () => {
    const { vp, cfun } = viewport();
    const getProperties = vp.getProperties;
    setVolumeTone(vp, { kind: "sigmoid" });
    expect(volumeToneOf(vp)).toBe("sigmoid");
    vp.setVOI({ lower: -0.25, upper: 3.5 });
    expect(vp.getProperties().voiRange).toEqual({ lower: -0.25, upper: 3.5 });
    expect(String(vp.getProperties().VOILUTFunction)).toContain("SIGMOID");
    expect(cfun().getSize()).toBe(1024);
    setVolumeTone(vp, null);
    expect(volumeToneOf(vp)).toBeNull();
    expect(vp.getProperties).toBe(getProperties);
    vp.setVOI({ lower: 0, upper: 1 });
    expect(vp.original).toHaveBeenCalledTimes(1);
  });
  it("VOI LUT: 表の区間は表、別の範囲を当てると線形に戻る", () => {
    const { vp, cfun } = viewport();
    setVolumeTone(vp, { kind: "voilut", lut });
    vp.setVOI({ lower: 0, upper: 2 });
    expect(cfun().getSize()).toBe(3);
    vp.setVOI({ lower: 0, upper: 9 });
    expect(volumeToneOf(vp)).toBeNull();
    expect(vp.original).toHaveBeenCalledWith({ lower: 0, upper: 9 });
  });
});
