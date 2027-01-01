import { describe, expect, it } from "vitest";
import { deshearStack } from "./shearStack";

const COLS = 8, ROWS = 6;
const PS: [number, number] = [0.5, 2];
const IOP = [0, 1, 0, 0, 0, -1]; // 矢状断（行は +y、列は −z）
/** 患者座標の一次式。線形補間なら、どこで読んでも式の値になる。 */
const value = (x: number, y: number, z: number) => 1000 + 3 * x + 5 * y + 7 * z;

/** 面は矢状断のまま、積む向きが面内の 2 方向へずれたスタック。画素は患者座標の式から作る。 */
function stack(shiftY: number, shiftZ: number) {
  const ipps = Array.from({ length: 5 }, (_, k) => [-4 * k, 10 + shiftY * k, 20 + shiftZ * k]);
  const slices = ipps.map((p) => Float32Array.from({ length: COLS * ROWS }, (_, n) => {
    const i = n % COLS, j = Math.floor(n / COLS);
    return value(p[0], p[1] + i * PS[0], p[2] - j * PS[1]);
  }));
  return { ipps, slices };
}

describe("deshearStack", () => {
  it("傾いていなければ直さない", () => {
    const s = stack(0, 0);
    expect(deshearStack(s.slices, s.ipps, IOP, COLS, ROWS, PS, 0)).toBeNull();
  });

  it("面内の 2 方向のずれを直すと、どの画素も自分の患者座標の値になる（元の外は余白値）", () => {
    for (const [sy, sz] of [[0.75, 1.3], [-0.75, -1.3]]) {
      const s = stack(sy, sz);
      const out = deshearStack(s.slices, s.ipps, IOP, COLS, ROWS, PS, -1)!;
      let inside = 0, outside = 0;
      out.slices.forEach((slice, k) => {
        for (let j = 0; j < out.rows; j++) for (let i = 0; i < out.cols; i++) {
          const w = [out.origin[0] - 4 * k, out.origin[1] + i * PS[0], out.origin[2] - j * PS[1]];
          const u = (w[1] - s.ipps[k][1]) / PS[0], v = (s.ipps[k][2] - w[2]) / PS[1];
          const got = slice[j * out.cols + i];
          if (u >= 0 && v >= 0 && u <= COLS - 1 && v <= ROWS - 1) {
            expect(got).toBeCloseTo(value(w[0], w[1], w[2]), 2);
            inside++;
          } else if (u < -0.5 || v < -0.5 || u > COLS - 0.5 || v > ROWS - 0.5) {
            expect(got).toBe(-1);
            outside++;
          }
        }
      });
      expect(inside).toBeGreaterThan(100);
      expect(outside).toBeGreaterThan(0);
    }
  });
});
