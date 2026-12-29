import { describe, expect, it } from "vitest";
import { maskVolumeFromGeometry } from "./depthVolume";
import type { SliceGeometry } from "./sliceGeometry";

/** 塗りの要約は、体積をスライスごとに求めて足す。まとめて求めた値と一致することを固定する。 */
describe("体積はスライスごとの和", () => {
  it("幅が不均一でも、1 枚ずつ求めた和がまとめた値と一致する", () => {
    const g = { order: [2, 0, 1], widths: [1, 2.5, 4], kind: "irregular", source: "ipp" } as unknown as SliceGeometry;
    const disc = (r: number) => Uint8Array.from({ length: 400 }, (_, i) => (((i % 20) - 10) ** 2 + (Math.floor(i / 20) - 10) ** 2 <= r * r ? 1 : 0));
    const slices = [3, 6, 8].map((r, stackIndex) => ({ stackIndex, labels: disc(r), width: 20, height: 20 }));
    const whole = maskVolumeFromGeometry(slices, g, 0.7, 0.9, 1).volumeMm3 as number;
    const sum = slices.reduce((a, s) => a + (maskVolumeFromGeometry([s], g, 0.7, 0.9, 1).volumeMm3 as number), 0);
    expect(whole).toBeGreaterThan(0);
    expect(sum).toBeCloseTo(whole, 9);
  });
});
