/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 真値は解析式。評価分布を一次関数のずれにすると、連続な探索のガンマは閉じた式で出る。 */
import { describe, expect, it } from "vitest";
import { makeVolume } from "../regGeometry";
import { computeGamma, GammaInputError, type GammaInput, type GammaSpec } from "./gammaCore";

type Vec3 = [number, number, number];

const AXIAL = [1, 0, 0, 0, 1, 0];

/** 患者座標の関数を格子に写す。 */
function dose(
  f: (x: number, y: number, z: number) => number,
  dims: readonly [number, number, number],
  spacing: Vec3,
  origin: Vec3,
  iop: number[] = AXIAL,
): GammaInput {
  const [nx, ny, nz] = dims;
  const n = [iop[1] * iop[5] - iop[2] * iop[4], iop[2] * iop[3] - iop[0] * iop[5], iop[0] * iop[4] - iop[1] * iop[3]];
  const data = new Float32Array(nx * ny * nz);
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const p = [0, 1, 2].map((a) => origin[a] + iop[a] * spacing[0] * i + iop[3 + a] * spacing[1] * j + n[a] * spacing[2] * k);
        data[(k * ny + j) * nx + i] = f(p[0], p[1], p[2]);
      }
  const volume = makeVolume(data, dims, iop, origin, spacing[0], spacing[1], [n[0] * spacing[2], n[1] * spacing[2], n[2] * spacing[2]]);
  return { volume, frameOfReferenceUid: "1.2", unit: "Gy" };
}

const spec = (reference: GammaInput, evaluated: GammaInput, over: Partial<GammaSpec> = {}): GammaSpec => ({
  reference,
  evaluated,
  doseDifferencePercent: 3,
  distanceToAgreementMm: 3,
  normalization: { kind: "global", referenceDose: 2 },
  maxGamma: 3,
  stepMm: 0.3,
  ...over,
});

const inner = (): [readonly [number, number, number], Vec3, Vec3] => [[9, 4, 3], [2, 2, 3], [0, 0, 0]];
/** 評価側は探索半径より広く覆う。 */
const wide = (): [readonly [number, number, number], Vec3, Vec3] => [[60, 40, 30], [1, 1, 1], [-20, -15, -12]];

describe("computeGamma", () => {
  it("does not step over the matching position when the dose is steep", () => {
    // 線量が合う位置が探索の格子点の間に来る。格子点だけを調べると、許容の狭い方向で大きく外れる。
    const G = 1; // Gy/mm。線量許容 0.06 Gy（2 Gy の 3%）に対して、刻み 0.3 mm で許容の 5 倍変わる。
    const delta = 0.06;
    for (const [u, s] of [[[1, 0, 0], 1.15], [[0.6, 0.8, 0], 1.45], [[2 / 3, 1 / 3, 2 / 3], -2.05]] as [Vec3, number][]) {
      const along = (x: number, y: number, z: number) => u[0] * x + u[1] * y + u[2] * z;
      const reference = dose((x, y, z) => 50 + G * along(x, y, z), ...inner());
      const evaluated = dose((x, y, z) => 50 + G * (along(x, y, z) - s), ...wide());
      const exact = Math.abs(s) / Math.sqrt(9 + (delta / G) ** 2);
      const r = computeGamma(spec(reference, evaluated));
      for (const g of r.gamma) {
        expect(g).toBeGreaterThanOrEqual(exact - 1e-4);
        expect(g - exact).toBeLessThan(0.07);
      }
    }
  });

  it("finds a match that sits just past a ridge of the evaluated grid", () => {
    // 評価線量は x = 3, 19, … の画素に山があり、そこで変化の向きが折れる。参照の線量に合うのは山の手前 0.02 mm だけ。
    const G = 1; // Gy/mm
    const ridge = (x: number) => 10 - G * Math.abs(((((x - 3 + 8) % 16) + 16) % 16) - 8);
    const reference = dose(() => 10 - 0.02, [2, 2, 2], [16, 1, 1], [0.95, 0, 0]);
    const evaluated = dose(ridge, [40, 12, 12], [1, 1, 1], [-8, -5, -5]);
    const exact = (3 - 0.02 - 0.95) / 3;
    const r = computeGamma(spec(reference, evaluated, { doseDifferencePercent: 0.3 }));
    expect(r.summary.passed).toBe(8);
    for (const g of r.gamma) {
      expect(g).toBeGreaterThanOrEqual(exact - 1e-3);
      expect(g).toBeLessThan(exact + 0.03);
    }
  });

  it("refuses an evaluated grid whose slices are sheared", () => {
    const a = dose(() => 1, ...inner());
    const volume = makeVolume(new Float32Array(27).fill(1), [3, 3, 3], AXIAL, [0, 0, 0], 1, 1, [0.6, 0, 0.8]);
    expect(() => computeGamma(spec(a, { ...a, volume }))).toThrow(/gamma\.grid/);
  });

  it("is zero for identical doses", () => {
    const f = (x: number, y: number, z: number) => 1 + 0.02 * x + 0.01 * y * y + 0.005 * z;
    const a = dose(f, ...inner());
    const r = computeGamma(spec(a, a));
    expect([...r.gamma].every((g) => g === 0)).toBe(true);
    expect(r.summary.passRate).toBe(1);
    expect(r.summary.evaluated).toBe(9 * 4 * 3);
  });

  it("matches the closed form for a shifted linear dose, never below it", () => {
    for (const [a, s, dta, dd] of [[0.02, 1, 3, 3], [0.02, 4, 3, 3], [0.1, 0.7, 2, 2], [0.005, 2, 3, 1]]) {
      const reference = dose((x) => 1 + a * x, ...inner());
      const evaluated = dose((x) => 1 + a * (x - s), ...wide());
      const delta = (dd / 100) * 2;
      const exact = Math.abs(s) / Math.sqrt(dta * dta + (delta / a) ** 2);
      let previous = Infinity;
      for (const stepMm of [1, 0.5, 0.125]) {
        const r = computeGamma(spec(reference, evaluated, { distanceToAgreementMm: dta, doseDifferencePercent: dd, stepMm }));
        const bound = (stepMm / 2) ** 2 * (1 / (dta * dta) + (a * a) / (delta * delta));
        let worst = 0;
        for (const g of r.gamma) {
          expect(g * g - exact * exact).toBeGreaterThan(-1e-4);
          expect(g * g - exact * exact).toBeLessThan(bound + 1e-4);
          worst = Math.max(worst, g - exact);
        }
        expect(worst).toBeLessThanOrEqual(previous + 1e-6);
        previous = worst;
      }
    }
  });

  it("is |ε|·D/Δ for a uniform dose difference, and local differs from global in low dose", () => {
    for (const d of [2, 0.4]) {
      const reference = dose(() => d, ...inner());
      const evaluated = dose(() => d * 1.05, ...wide());
      const global = computeGamma(spec(reference, evaluated));
      const local = computeGamma(spec(reference, evaluated, { normalization: { kind: "local" } }));
      expect(global.gamma[0]).toBeCloseTo((0.05 * d) / 0.06, 4);
      expect(local.gamma[0]).toBeCloseTo(0.05 / 0.03, 4);
    }
  });

  it("takes the local tolerance from each reference point, not from the maximum", () => {
    const f = (x: number) => (x < 8 ? 0.4 : 2);
    const reference = dose(f, ...inner());
    const evaluated = dose((x) => 1.05 * f(x), [60, 40, 30], [1, 1, 1], [-20, -15, -12]);
    const local = computeGamma(spec(reference, evaluated, { normalization: { kind: "local" } }));
    expect(local.gamma[0]).toBeCloseTo(0.05 / 0.03, 4); // x = 0、段差は 8 mm 先
    const global = computeGamma(spec(reference, evaluated));
    expect(global.gamma[0]).toBeCloseTo((0.05 * 0.4) / 0.06, 4);
  });

  it("does not depend on the evaluated grid or on the slice orientation", () => {
    const oblique = [0.8, 0.6, 0, -0.6, 0.8, 0];
    const reference = dose((x) => 1 + 0.02 * x, [5, 5, 3], [2, 1.5, 3], [1, 2, 3], oblique);
    const exact = 2 / Math.sqrt(9 + 9);
    for (const [dims, sp, origin, iop] of [
      [[60, 40, 30], [1, 1, 1], [-25, -15, -12], AXIAL],
      [[40, 40, 24], [1.6, 1.1, 1.5], [-25, -18, -14], AXIAL],
      [[60, 60, 30], [1, 1, 1], [-20, -40, -10], oblique],
    ] as const) {
      const evaluated = dose((x) => 1 + 0.02 * (x - 2), dims, [...sp] as Vec3, [...origin] as Vec3, [...iop]);
      const r = computeGamma(spec(reference, evaluated, { stepMm: 0.25 }));
      expect(r.summary.outOfCoverage).toBe(0);
      for (const g of r.gamma) expect(g).toBeCloseTo(exact, 2);
    }
  });

  it("treats one slice like the middle of a volume", () => {
    const f = (x: number) => 1 + 0.02 * x;
    const evaluated = dose((x) => 1 + 0.02 * (x - 2), ...wide());
    const flat = computeGamma(spec(dose(f, [9, 4, 1], [2, 2, 3], [0, 0, 0]), evaluated));
    const full = computeGamma(spec(dose(f, ...inner()), evaluated));
    expect([...flat.gamma]).toEqual([...full.gamma.slice(0, 36)]);
  });

  it("leaves excluded and uncovered points as NaN and counts them apart", () => {
    const reference = dose((x) => (x < 8 ? 0.1 : 2), ...inner());
    const evaluated = dose(() => 2, [13, 30, 30], [1, 1, 1], [-1, -10, -10]); // x は 11 まで
    const r = computeGamma(spec(reference, evaluated, { cutoffPercentOfReference: 10 }));
    expect(r.summary.belowCutoff).toBe(4 * 4 * 3);
    expect(r.summary.outOfCoverage).toBe(3 * 4 * 3); // x = 12, 14, 16
    expect(r.summary.evaluated).toBe(2 * 4 * 3); // x = 8, 10
    expect([...r.gamma].filter(Number.isNaN)).toHaveLength(7 * 4 * 3);
    const none = computeGamma(spec(reference, evaluated, { cutoffPercentOfReference: 200 }));
    expect(none.summary.passRate).toBeNull();
  });

  it("caps at maxGamma without changing the pass count", () => {
    const reference = dose(() => 1, ...inner());
    const evaluated = dose(() => 2, ...wide());
    const r = computeGamma(spec(reference, evaluated, { maxGamma: 2 }));
    expect(r.summary.gammaMax).toBe(2);
    expect(r.summary.passed).toBe(0);
  });

  it("refuses inputs it cannot judge", () => {
    const a = dose(() => 1, ...inner());
    const skew = dose(() => 1, [3, 3, 3], [1, 1, 1], [0, 0, 0], [1, 0, 0, 0.6, 0.8, 0]);
    const cases: [Partial<GammaSpec>, string][] = [
      [{ evaluated: { ...a, frameOfReferenceUid: "9" } }, "gamma.frameOfReference"],
      [{ evaluated: { ...a, unit: "relative" } }, "gamma.units"],
      [{ normalization: { kind: "global", referenceDose: 0 } }, "gamma.parameter"],
      [{ normalization: { kind: "global", referenceDose: NaN } }, "gamma.parameter"],
      [{ normalization: undefined }, "gamma.parameter"],
      [{ doseDifferencePercent: undefined }, "gamma.parameter"],
      [{ distanceToAgreementMm: 0 }, "gamma.parameter"],
      [{ stepMm: undefined }, "gamma.parameter"],
      [{ stepMm: 1e-6 }, "gamma.parameter"],
      [{ maxGamma: 0.5 }, "gamma.parameter"],
      [{ evaluated: skew }, "gamma.grid"],
    ];
    for (const [over, code] of cases) {
      let got = "";
      try {
        computeGamma(spec(a, a, over));
      } catch (e) {
        got = e instanceof GammaInputError ? e.code : String(e);
      }
      expect(got, JSON.stringify(Object.keys(over))).toBe(code);
    }
  });
});
