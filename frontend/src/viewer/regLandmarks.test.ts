import { describe, expect, it } from "vitest";
import { fitLandmarks, type LandmarkPair } from "./regLandmarks";
import { mat4FromEulerDeg, type Vec3 } from "./regTransform";

let seed = 1;
const rand = () => ((seed = (seed * 48271) % 2147483647) / 2147483647) * 2 - 1;
const point = (): Vec3 => [rand() * 120, rand() * 120, rand() * 80];
const map = (m: ArrayLike<number>, p: Vec3): Vec3 =>
  [0, 1, 2].map((i) => m[i * 4] * p[0] + m[i * 4 + 1] * p[1] + m[i * 4 + 2] * p[2] + m[i * 4 + 3]) as Vec3;
const det = (m: ArrayLike<number>) =>
  m[0] * (m[5] * m[10] - m[6] * m[9]) - m[1] * (m[4] * m[10] - m[6] * m[8]) + m[2] * (m[4] * m[9] - m[5] * m[8]);

function truth() {
  const m = mat4FromEulerDeg(rand() * 180, rand() * 180, rand() * 180);
  m[3] = rand() * 50; m[7] = rand() * 50; m[11] = rand() * 50;
  return m;
}
const pairsOf = (m: ArrayLike<number>, fixed: Vec3[], noise = 0): LandmarkPair[] =>
  fixed.map((p) => ({ fixed: p, moving: map(m, p).map((v) => v + rand() * noise) as Vec3 }));
const cost = (m: ArrayLike<number>, pairs: LandmarkPair[]) =>
  pairs.reduce((a, p) => a + map(m, p.fixed).reduce((s, v, i) => s + (v - p.moving[i]) ** 2, 0), 0);
const fit = (pairs: LandmarkPair[]) => {
  const r = fitLandmarks(pairs, 1);
  if (!r.ok) throw new Error(r.reason);
  return r.fit;
};

describe("fitLandmarks", () => {
  it("3 点（常に同一平面）と多点で、掛けた変換がそのまま求まる", () => {
    for (let n = 0; n < 200; n++) {
      const m = truth(), count = 3 + (n % 5);
      const got = fit(pairsOf(m, Array.from({ length: count }, point)));
      for (let i = 0; i < 12; i++) expect(got.matrix[i]).toBeCloseTo(m[i], 5);
      expect(got.rmsMm).toBeLessThan(1e-6);
      expect(det(got.matrix)).toBeCloseTo(1, 9);
    }
  });
  it("誤差のある点では、回転・平行移動をどちらへ少し変えてもずれの和が減らない", () => {
    for (let n = 0; n < 50; n++) {
      const pairs = pairsOf(truth(), Array.from({ length: 5 }, point), 4);
      const got = fit(pairs);
      const best = cost(got.matrix, pairs);
      expect(got.residualsMm.reduce((a, e) => a + e * e, 0)).toBeCloseTo(best, 6);
      for (let axis = 0; axis < 3; axis++) for (const step of [-0.5, 0.5]) {
        const angles = [0, 0, 0]; angles[axis] = step;
        const d = mat4FromEulerDeg(angles[0], angles[1], angles[2]);
        const turned = got.matrix.slice();
        for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) turned[i * 4 + j] = [0, 1, 2].reduce((a, k) => a + d[i * 4 + k] * got.matrix[k * 4 + j], 0);
        expect(cost(turned, pairs)).toBeGreaterThan(best - 1e-6);
        const moved = got.matrix.slice(); moved[axis * 4 + 3] += step;
        expect(cost(moved, pairs)).toBeGreaterThan(best - 1e-6);
      }
    }
  });
  it("鏡像の点の組でも、鏡像にはしない（回転だけで、ずれが残る）", () => {
    const fixed: Vec3[] = [[0, 0, 0], [50, 0, 0], [0, 30, 0], [0, 0, 20]];
    const got = fit(fixed.map((p) => ({ fixed: p, moving: [-p[0], p[1], p[2]] as Vec3 })));
    expect(det(got.matrix)).toBeCloseTo(1, 9);
    expect(got.rmsMm).toBeGreaterThan(1);
  });
  it("2 組・一直線・ほぼ一直線は断り、誤差より広がった点は通す", () => {
    const line = (off: number): LandmarkPair[] =>
      [[0, 0, 0], [40, 0, 0], [80, off, 0]].map((p) => ({ fixed: p as Vec3, moving: p as Vec3 }));
    expect(fitLandmarks(line(10).slice(0, 2), 1)).toEqual({ ok: false, reason: "tooFew" });
    expect(fitLandmarks(line(0), 0)).toEqual({ ok: false, reason: "collinear" });
    expect(fitLandmarks(line(1), 1)).toEqual({ ok: false, reason: "collinear" });
    expect(fitLandmarks(line(10), 1).ok).toBe(true);
  });
});
