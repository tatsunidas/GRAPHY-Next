import { describe, expect, it } from "vitest";
import { registerRigid } from "./regCore";
import { makeVolume, type RegVolume } from "./regGeometry";
import { judgeAlignment } from "./priorQuality";

const LIMITS = { translationMm: 200, rotationDeg: 45 };
const N = 64;
const MM = 3;

/** 非対称な体（楕円の胴と 3 つの球）。`shift` は体を撮影の座標で動かした量（mm）。 */
function phantom(shift: [number, number, number], spheres: [number, number, number, number, number][], zFrom = 0, nz = N): RegVolume {
  const data = new Float32Array(N * N * nz);
  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const x = i * MM - shift[0], y = j * MM - shift[1], z = (k + zFrom) * MM - shift[2];
        let v = -1000;
        if (((x - 96) / 75) ** 2 + ((y - 96) / 55) ** 2 + ((z - 96) / 85) ** 2 <= 1) v = 40;
        for (const [cx, cy, cz, r, hu] of spheres) {
          if (Math.hypot(x - cx, y - cy, z - cz) <= r) v = hu;
        }
        data[k * N * N + j * N + i] = v;
      }
    }
  }
  return makeVolume(data, [N, N, nz], [1, 0, 0, 0, 1, 0], [0, 0, zFrom * MM], MM, MM, [0, 0, MM]);
}
const BODY: [number, number, number, number, number][] = [[70, 80, 70, 22, -800], [125, 100, 120, 16, 700], [100, 75, 95, 12, 300]];
const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const still = { matrix: identity, translationMm: [0, 0, 0], eulerDeg: [0, 0, 0] };

describe("前回検査の位置合わせの判定", () => {
  it("既知のずれを回収して、成功になる", () => {
    const shift: [number, number, number] = [9, -6, 15];
    const fixed = phantom([0, 0, 0], BODY);
    const moving = phantom(shift, BODY);
    const r = registerRigid(fixed, moving, { sameModality: true, limits: LIMITS });
    const m = Array.from(r.transform.matrix);
    for (const p of [[96, 96, 96], [125, 100, 120]]) {
      const q = [0, 1, 2].map((a) => m[a * 4] * p[0] + m[a * 4 + 1] * p[1] + m[a * 4 + 2] * p[2] + m[a * 4 + 3]);
      q.forEach((v, a) => expect(Math.abs(v - (p[a] + shift[a]))).toBeLessThan(MM));
    }
    const quality = judgeAlignment(fixed, moving, { matrix: m, translationMm: r.parameters.translationMm, eulerDeg: r.parameters.eulerDeg }, LIMITS);
    expect(quality.failure).toBeNull();
    expect(quality.correlation).toBeGreaterThan(0.9);
  }, 60_000);

  it("似ていない画像は similarity で落ちる", () => {
    const fixed = phantom([0, 0, 0], BODY);
    let seed = 1;
    const noise = new Float32Array(fixed.data.length).map(() => ((seed = (seed * 48271) % 2147483647) % 2000) - 1000);
    const moving = makeVolume(noise, [N, N, N], [1, 0, 0, 0, 1, 0], [0, 0, 0], MM, MM, [0, 0, MM]);
    expect(judgeAlignment(fixed, moving, still, LIMITS).failure).toBe("similarity");
  });

  it("体の重なりが半分に届かなければ overlap で落ちる", () => {
    const fixed = phantom([0, 0, 0], BODY);
    const moved = { matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 150, 0, 0, 0, 1], translationMm: [0, 0, 150], eulerDeg: [0, 0, 0] };
    expect(judgeAlignment(fixed, phantom([0, 0, 0], BODY), moved, LIMITS).failure).toBe("overlap");
  });

  it("探索範囲の端に張り付いた結果は limit で落ちる", () => {
    const fixed = phantom([0, 0, 0], BODY);
    expect(judgeAlignment(fixed, fixed, { ...still, translationMm: [200, 0, 0] }, LIMITS).failure).toBe("limit");
    expect(judgeAlignment(fixed, fixed, { ...still, eulerDeg: [0, -45, 0] }, LIMITS).failure).toBe("limit");
    expect(judgeAlignment(fixed, fixed, still, LIMITS).failure).toBeNull();
  });
});
