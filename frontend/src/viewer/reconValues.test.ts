import { describe, expect, it } from "vitest";
import { encodeFrames } from "./derivedSeriesEncode";
import { finishSlice, isIntegralData, toneInStored } from "./reconValues";
import { createReslicer, type ResliceVolume } from "./reslice";

const slice = (value: number, data: (v: number[]) => ArrayLike<number> = (v) => new Float32Array(v)) => {
  const values = Array<number>(27).fill(value);
  const vol: ResliceVolume = { data: data(values), dimensions: [3, 3, 3], spacing: [1, 1, 1], origin: [0, 0, 0], direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
  const r = createReslicer(vol, { origin: [0, 0, 1], rowDir: [1, 0, 0], colDir: [0, 1, 0], cols: 2, rows: 2, colSpacing: 1, rowSpacing: 1 }, { numSlices: 1, thickness: 1, gap: 0, mode: "SLICECUT" });
  return finishSlice(r.sliceAt(0), isIntegralData(vol.data));
};

/** 保存される画素と係数から、実際の量を戻す。 */
const restored = (frame: Float32Array) => {
  const e = encodeFrames([frame]);
  return { value: e.frames[0][0] * e.slope + e.intercept, identity: e.identity, slope: e.slope };
};

describe("reslice values", () => {
  it("maps a window into stored values", () => {
    const tone = { window: { center: 100, width: 50 }, tone: "x" };
    expect(toneInStored(tone, 2, 10)).toEqual({ window: { center: 45, width: 25 }, tone: "x" });
    expect(toneInStored(tone, 1, 0)).toBe(tone);
    expect(toneInStored(null, 2, 0)).toBeNull();
  });

  it("keeps fractions and values beyond 16 bits in the stored pixels", () => {
    for (const v of [2.4, 40000, 100000, -40000.5]) {
      const frame = slice(v);
      expect(frame[0]).toBeCloseTo(v, 2);
      const r = restored(frame);
      expect(Math.abs(r.value - v)).toBeLessThanOrEqual(r.slope);
    }
  });

  it("leaves integer volumes as before: rounded, stored as is", () => {
    const frame = slice(-1000, (v) => new Int16Array(v));
    expect(restored(frame)).toEqual({ value: -1000, identity: true, slope: 1 });
    expect(finishSlice(new Float32Array([1.4, 1.6, -2.5]), true)).toEqual(new Float32Array([1, 2, -2]));
  });
});
