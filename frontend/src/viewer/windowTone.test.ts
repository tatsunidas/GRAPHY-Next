import { describe, expect, it } from "vitest";

import { sigmoidUnit } from "./toneCurve";
import { applyWindow } from "./windowBake";
import { applyWindow as applyXaWindow } from "./xaFrameExport";

const values = Float32Array.from([-1000, -160, 40, 240, 1000]);
const win = { windowCenter: 40, windowWidth: 400, invert: false };
const lut = { firstValueMapped: -160, bitsPerEntry: 8, values: Uint16Array.from([7, 9, 250]) };

describe("焼き込みの階調", () => {
  for (const [name, bake] of [["windowBake", applyWindow], ["xaFrameExport", applyXaWindow]] as const) {
    it(`${name}: SIGMOID は式、VOI LUT は表、無指定は線形のまま`, () => {
      expect([...bake(values, { ...win, tone: null })]).toEqual([...bake(values, win)]);
      const s = bake(values, { ...win, tone: { kind: "sigmoid" } });
      values.forEach((v, i) => expect(Math.abs(s[i] - 255 * sigmoidUnit(v, 40, 400))).toBeLessThanOrEqual(0.5));
      expect([...bake(values, { ...win, tone: { kind: "voilut", lut } })]).toEqual([7, 7, 250, 250, 250]);
      const inv = bake(values, { ...win, invert: true, tone: { kind: "voilut", lut } });
      expect([inv[0], inv[2]]).toEqual([248, 5]);
    });
  }
});
