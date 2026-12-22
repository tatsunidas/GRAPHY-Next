import { describe, expect, it } from "vitest";
import { buildThresholdSurface, isClosedSurface, polyFromArrays, surfaceAreaMm2, SurfaceTooManyError, SURFACE_TRIANGLES_MAX, type SurfaceGeom } from "./thresholdSurface";
import { validateMesh } from "./meshRepair";

const ID = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const geomOf = (n: number): SurfaceGeom => ({ dims: [n, n, n], spacing: [1, 1, 1], origin: [0, 0, 0], direction: ID });

function balls(n: number, balls: { c: number[]; r: number }[], bg = -1000, v = 300): Int16Array {
  const d = new Int16Array(n * n * n);
  for (let k = 0; k < n; k++) for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    let out = bg;
    for (const b of balls) {
      const f = Math.min(1, Math.max(0, 0.5 + (b.r - Math.hypot(i - b.c[0], j - b.c[1], k - b.c[2]))));
      out = Math.max(out, Math.round(bg + (v - bg) * f));
    }
    d[(k * n + j) * n + i] = out;
  }
  return d;
}
/** 種つきの乱数（再現できる雑音）。 */
function noise(n: number, seed: number, border: boolean): Int16Array {
  let s = seed >>> 0;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
  const d = new Int16Array(n * n * n);
  for (let k = 0; k < n; k++) for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const edge = i === 0 || j === 0 || k === 0 || i === n - 1 || j === n - 1 || k === n - 1;
    d[(k * n + j) * n + i] = border && edge ? -1000 : Math.round(rnd() * 200 - 100);
  }
  return d;
}
const opts = (threshold: number, o: Partial<{ smoothIterations: number; largestOnly: boolean; maxTriangles: number }> = {}) => ({ threshold, smoothIterations: 0, largestOnly: false, ...o });

describe("isClosedSurface（辺を並べ替えて数える方式）と validateMesh の一致", () => {
  const cases: [string, Int16Array, number][] = [
    ["内側に収まる球（閉）", balls(24, [{ c: [11.5, 11.5, 11.5], r: 7 }]), 0],
    ["ボリュームの端で切れる球（開）", balls(24, [{ c: [11.5, 11.5, 2], r: 7 }]), 0],
    ["離れた 2 つの球（閉）", balls(32, [{ c: [9, 15, 15], r: 5 }, { c: [22, 15, 15], r: 5 }]), 0],
    ["雑音（縁を背景にして閉じる）seed 1", noise(18, 1, true), 0],
    ["雑音（縁を背景にして閉じる）seed 2", noise(18, 2, true), 20],
    ["雑音（縁あり・開）seed 3", noise(18, 3, false), 0],
    ["雑音（縁あり・開）seed 4", noise(18, 4, false), -30],
  ];
  for (const [name, data, thr] of cases) {
    it(name, () => {
      const g = geomOf(Math.round(Math.cbrt(data.length)));
      const r = buildThresholdSurface(data, g, opts(thr))!;
      expect(r).not.toBeNull();
      const ref = validateMesh(polyFromArrays(r)).isClosed;
      expect(isClosedSurface(r.tris)).toBe(ref);
      expect(r.closed).toBe(ref);
    });
  }
  it("正例と負例の両方が実在する（検査が空振りしない）", () => {
    const closedR = buildThresholdSurface(balls(24, [{ c: [11.5, 11.5, 11.5], r: 7 }]), geomOf(24), opts(0))!;
    const openR = buildThresholdSurface(balls(24, [{ c: [11.5, 11.5, 2], r: 7 }]), geomOf(24), opts(0))!;
    expect(closedR.closed).toBe(true);
    expect(openR.closed).toBe(false);
  });
  it("三角形が 1 枚だけ・退化だけの入力", () => {
    expect(isClosedSurface(new Uint32Array([0, 1, 2]))).toBe(false); // 辺が 1 回ずつ＝開
    expect(isClosedSurface(new Uint32Array([0, 0, 1, 2, 2, 3]))).toBe(true); // 退化は数えない＝辺なし
    expect(isClosedSurface(new Uint32Array([0, 1, 2, 0, 2, 1]))).toBe(true); // 表裏 2 枚で閉じる
  });
});

describe("面積・上限", () => {
  it("areaMm2 は面から数えた値と一致する", () => {
    const r = buildThresholdSurface(balls(24, [{ c: [11.5, 11.5, 11.5], r: 7 }]), geomOf(24), opts(0, { smoothIterations: 15 }))!;
    expect(r.areaMm2).toBeCloseTo(surfaceAreaMm2(r), 6);
    expect(r.areaMm2).toBeGreaterThan(4 * Math.PI * 49 * 0.9);
  });
  it("三角形が上限を超えたら SurfaceTooManyError（ちょうどは通り、1 つ少ない上限は落ちる）", () => {
    const data = balls(24, [{ c: [11.5, 11.5, 11.5], r: 7 }]);
    const n = buildThresholdSurface(data, geomOf(24), opts(0))!.tris.length / 3;
    expect(buildThresholdSurface(data, geomOf(24), opts(0, { maxTriangles: n }))).not.toBeNull();
    let err: unknown;
    try { buildThresholdSurface(data, geomOf(24), opts(0, { maxTriangles: n - 1 })); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(SurfaceTooManyError);
    expect((err as SurfaceTooManyError).triangles).toBe(n);
  });
  it("上限の判定は「最大の連結成分だけ」のあとで行う（破片が多くても本体が上限内なら通る）", () => {
    const data = balls(40, [{ c: [10, 20, 20], r: 6 }, { c: [30, 12, 12], r: 2 }, { c: [30, 28, 28], r: 2 }, { c: [30, 12, 28], r: 2 }]);
    const all = buildThresholdSurface(data, geomOf(40), opts(0))!.tris.length / 3;
    const main = buildThresholdSurface(data, geomOf(40), opts(0, { largestOnly: true }))!.tris.length / 3;
    expect(main).toBeLessThan(all);
    expect(buildThresholdSurface(data, geomOf(40), opts(0, { largestOnly: true, maxTriangles: main }))).not.toBeNull();
    expect(() => buildThresholdSurface(data, geomOf(40), opts(0, { maxTriangles: main }))).toThrow(SurfaceTooManyError);
  });
  it("既定の上限は 300 万", () => {
    expect(SURFACE_TRIANGLES_MAX).toBe(3_000_000);
  });
});
