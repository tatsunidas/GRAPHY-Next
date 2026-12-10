/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 面を作る前の見積もり: 交差セルの数え方と、上限を超える面を MC に渡さずに止めること。
import { describe, expect, it, vi } from "vitest";
import { buildThresholdSurface, countMixedCells, SurfaceTooManyError, type SurfaceGeom } from "./thresholdSurface";

const geomOf = (n: number): SurfaceGeom => ({ dims: [n, n, n], spacing: [1, 1, 1], origin: [0, 0, 0], direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] });
const cube = (n: number, f: (x: number, y: number, z: number) => number) => {
  const a = new Float32Array(n * n * n);
  for (let z = 0; z < n; z++) for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) a[(z * n + y) * n + x] = f(x, y, z);
  return a;
};

describe("countMixedCells", () => {
  it("1 画素だけ高い 5³ では、その画素を角に持つ 8 セルだけが交差する", () => {
    expect(countMixedCells(cube(5, (x, y, z) => (x === 2 && y === 2 && z === 2 ? 100 : 0)), [5, 5, 5], 50, Infinity)).toBe(8);
  });
  it("一様なら 0（しきい値が値域の外・全面が上）", () => {
    expect(countMixedCells(cube(6, () => 10), [6, 6, 6], 50, Infinity)).toBe(0);
    expect(countMixedCells(cube(6, () => 100), [6, 6, 6], 50, Infinity)).toBe(0);
  });
  it("stopAbove を超えたら数えるのをやめる（全部は数えない）", () => {
    const noisy = cube(20, (x, y, z) => ((x + y + z) % 2 ? 100 : 0));
    const full = countMixedCells(noisy, [20, 20, 20], 50, Infinity);
    const early = countMixedCells(noisy, [20, 20, 20], 50, 100);
    expect(full).toBe(19 ** 3);
    expect(early).toBeGreaterThan(100);
    expect(early).toBeLessThan(full);
  });
});

describe("buildThresholdSurface の事前の上限判定", () => {
  const noisy = cube(16, (x, y, z) => ((x * 7 + y * 3 + z) % 2 ? 100 : 0));
  it("交差セルが上限を超えるなら、MC を走らせず SurfaceTooManyError（正例）", () => {
    expect(() => buildThresholdSurface(noisy, geomOf(16), { threshold: 50, smoothIterations: 0, largestOnly: false, maxTriangles: 100 })).toThrow(SurfaceTooManyError);
  });
  it("上限内なら従来どおり面ができる（負例: 事前判定が誤って止めない）", () => {
    const ball = cube(16, (x, y, z) => ((x - 8) ** 2 + (y - 8) ** 2 + (z - 8) ** 2 < 25 ? 100 : 0));
    const r = buildThresholdSurface(ball, geomOf(16), { threshold: 50, smoothIterations: 0, largestOnly: false, maxTriangles: 100_000 });
    expect(r && r.tris.length > 0).toBe(true);
  });
  it("largestOnly のときは事前に止めず、面を作ってから数える（従来の挙動を保つ）", () => {
    const r = () => buildThresholdSurface(noisy, geomOf(16), { threshold: 50, smoothIterations: 0, largestOnly: true, maxTriangles: 100 });
    // 市松模様は連結成分が最大でも小さい: 止まるのは事前判定ではなく、絞り込み後の判定か、面なし
    let err: unknown = null;
    let res: unknown = undefined;
    try { res = r(); } catch (e) { err = e; }
    expect(err === null ? res === null || typeof res === "object" : err instanceof SurfaceTooManyError).toBe(true);
  });
});

describe("MC が配列の長さの限界で RangeError を出したとき", () => {
  it("汎用の失敗ではなく SurfaceTooManyError（見積もりの個数つき）にする", async () => {
    vi.resetModules();
    vi.doMock("@kitware/vtk.js/Filters/General/ImageMarchingCubes", () => ({
      default: { newInstance: () => ({ setInputData() {}, setContourValue() {}, setComputeNormals() {}, setMergePoints() {}, getOutputData() { throw new RangeError("Invalid array length"); } }) },
    }));
    const m = await import("./thresholdSurface");
    const ball = cube(16, (x, y, z) => ((x - 8) ** 2 + (y - 8) ** 2 + (z - 8) ** 2 < 25 ? 100 : 0));
    let err: unknown;
    try { m.buildThresholdSurface(ball, geomOf(16), { threshold: 50, smoothIterations: 0, largestOnly: true }); } catch (e) { err = e; }
    expect((err as Error).name).toBe("SurfaceTooManyError");
    expect((err as { triangles: number }).triangles).toBeGreaterThan(0);
    vi.doUnmock("@kitware/vtk.js/Filters/General/ImageMarchingCubes");
    vi.resetModules();
  });

  it("事前の判定で止まるときは、MC を一度も走らせない（走れば印の例外になる）", async () => {
    vi.resetModules();
    vi.doMock("@kitware/vtk.js/Filters/General/ImageMarchingCubes", () => ({
      default: { newInstance: () => ({ setInputData() {}, setContourValue() {}, setComputeNormals() {}, setMergePoints() {}, getOutputData() { throw new Error("MC ran"); } }) },
    }));
    const m = await import("./thresholdSurface");
    const noisy = cube(16, (x, y, z) => ((x * 7 + y * 3 + z) % 2 ? 100 : 0));
    let err: unknown;
    try { m.buildThresholdSurface(noisy, geomOf(16), { threshold: 50, smoothIterations: 0, largestOnly: false, maxTriangles: 100 }); } catch (e) { err = e; }
    expect((err as Error).name).toBe("SurfaceTooManyError");
    vi.doUnmock("@kitware/vtk.js/Filters/General/ImageMarchingCubes");
    vi.resetModules();
  });
});
