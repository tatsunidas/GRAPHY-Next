import { describe, expect, it } from "vitest";
import { collectLumen, defaultLMaxMm, edgeWidth, fillCavities, findSeedAbove, growAbove, thresholdFromLumen } from "./boneRemoval";
import { makePhantom } from "./boneRemoval.phantom";

const drain = <T>(g: Generator<number, T>): T => {
  let r = g.next();
  while (!r.done) r = g.next();
  return r.value;
};

/**
 * 縁の幅の上限 L_max の既定値の根拠。縁の幅の広さ（皮質の値・PSF）を振ったファントムで L_max を 0.5〜12 mm に振り、
 * r が平坦な範囲（L_max = 12 mm の r との差が刻みの半分以内）を調べる。
 * 下の限界: L_max が縁の幅より短いと有効な線が無くなる。上の限界は無い（接する線は外れるか、外れずに r が
 * 中央値に影響しない少数）。既定値 = 最大の画素間隔 × 4 は、測った範囲の平坦な側にある。
 */
describe("L_max の掃引（縁の幅が平坦な範囲）", () => {
  const variants: Array<[number, number]> = [
    [1200, 0.64],
    [1200, 1.5],
    [700, 1.0],
    [700, 2.0],
  ];
  const sweep = [0.5, 1, 1.5, 2, 3, 4, 6, 8, 12];
  for (const [bone, sigma] of variants) {
    it(`皮質 ${bone} HU・PSF σ ${sigma} mm`, () => {
      const ph = makePhantom({ boneHu: bone, sigmaPsf: sigma });
      const lum = collectLumen(ph.data, ph.dims, ph.indexAt(11.5, 0, 40));
      if (!lum.ok) throw new Error("lumen");
      const th = thresholdFromLumen(lum.values, ph.data);
      const seed = findSeedAbove(ph.data, ph.dims, ph.spacing, ph.indexAt(-12, 8, 40), th.T, 4)!;
      const g = drain(growAbove(ph.data, ph.dims, seed, th.T))!;
      drain(fillCavities(g.mask, ph.dims, g.box));
      const rAt = (L: number) => {
        const e = drain(edgeWidth(ph.data, ph.dims, ph.spacing, g.mask, g.box, th, { lMaxMm: L }));
        return e.ok ? e.rMm : NaN;
      };
      const ref = rAt(12);
      const tol = Math.min(...ph.spacing) / 4; // 刻み（最小間隔の 1/2）の半分
      for (const L of sweep) {
        if (L >= 2) expect(Math.abs(rAt(L) - ref)).toBeLessThanOrEqual(tol);
      }
      // 既定値は平坦な範囲の中
      const def = defaultLMaxMm(ph.spacing);
      expect(def).toBeGreaterThanOrEqual(2);
      expect(def).toBeLessThanOrEqual(12);
      expect(Math.abs(rAt(def) - ref)).toBeLessThanOrEqual(tol);
      // 下の限界が実在する（短すぎると測れない）。最も広い縁では 0.5 mm で測れない
      if (bone === 700 && sigma === 2.0) expect(Number.isNaN(rAt(0.5))).toBe(true);
    });
  }
});
