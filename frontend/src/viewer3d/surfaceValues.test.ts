import { describe, expect, it } from "vitest";
import type { VolumeGeom } from "../viewer/labelVolume";
import { autoRange, countFinite, isUsableRange, sampleSurfaceValues } from "./surfaceValues";

/** 線形の場 f(x,y,z) = 3x + 5y - 2z + 7 を、軸並行でない向きの格子で作る。三線形は線形の場で厳密。 */
const F = (w: [number, number, number]): number => 3 * w[0] + 5 * w[1] - 2 * w[2] + 7;

function makeVolume(direction: number[]): { geom: VolumeGeom; scalars: Float32Array } {
  const geom: VolumeGeom = { dims: [6, 5, 4], spacing: [0.8, 1.3, 2.1], origin: [10, -20, 30], direction };
  const [nx, ny, nz] = geom.dims;
  const scalars = new Float32Array(nx * ny * nz);
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const lx = i * geom.spacing[0], ly = j * geom.spacing[1], lz = k * geom.spacing[2];
        const d = geom.direction;
        // VolumeGeom: world = origin + R·local（R の列が軸の方向）。
        scalars[k * nx * ny + j * nx + i] = F([
          geom.origin[0] + d[0] * lx + d[1] * ly + d[2] * lz,
          geom.origin[1] + d[3] * lx + d[4] * ly + d[5] * lz,
          geom.origin[2] + d[6] * lx + d[7] * ly + d[8] * lz,
        ]);
      }
  return { geom, scalars };
}

const IDENT = [1, 0, 0, 0, 1, 0, 0, 0, 1];
// z 軸まわり 30°・x 軸まわり 20° の回転（正規直交）。
const c1 = Math.cos(Math.PI / 6), s1 = Math.sin(Math.PI / 6), c2 = Math.cos(Math.PI / 9), s2 = Math.sin(Math.PI / 9);
const Rz = [c1, -s1, 0, s1, c1, 0, 0, 0, 1];
const Rx = [1, 0, 0, 0, c2, -s2, 0, s2, c2];
const mul = (a: number[], b: number[]): number[] => {
  const o = new Array(9).fill(0);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) for (let k = 0; k < 3; k++) o[r * 3 + c] += a[r * 3 + k] * b[k * 3 + c];
  return o;
};
const OBLIQUE = mul(Rz, Rx);

function pointsInside(geom: VolumeGeom, fracs: [number, number, number][]): Float32Array {
  const d = geom.direction;
  const out: number[] = [];
  for (const [a, b, c] of fracs) {
    const lx = a * (geom.dims[0] - 1) * geom.spacing[0], ly = b * (geom.dims[1] - 1) * geom.spacing[1], lz = c * (geom.dims[2] - 1) * geom.spacing[2];
    out.push(
      geom.origin[0] + d[0] * lx + d[1] * ly + d[2] * lz,
      geom.origin[1] + d[3] * lx + d[4] * ly + d[5] * lz,
      geom.origin[2] + d[6] * lx + d[7] * ly + d[8] * lz,
    );
  }
  return Float32Array.from(out);
}

describe("sampleSurfaceValues", () => {
  for (const [name, dir] of [["軸並行", IDENT], ["斜位", OBLIQUE]] as const) {
    it(`${name}: 線形の場の値が式と一致する（内部・端・角）`, () => {
      const { geom, scalars } = makeVolume(dir);
      const fr: [number, number, number][] = [[0.31, 0.62, 0.45], [0, 0, 0], [1, 1, 1], [1, 0, 0.5], [0.5, 1, 1]];
      const pts = pointsInside(geom, fr);
      const v = sampleSurfaceValues(pts, { scalars, geom, unit: "HU" });
      for (let i = 0; i < fr.length; i++) {
        expect(v[i]).toBeCloseTo(F([pts[i * 3], pts[i * 3 + 1], pts[i * 3 + 2]]), 2);
      }
    });
  }
  it("斜位のボリュームを転置を取り違えた向きで読むと、値がずれる（検査器の負例）", () => {
    const { geom, scalars } = makeVolume(OBLIQUE);
    const pts = pointsInside(geom, [[0.31, 0.62, 0.45], [0.7, 0.2, 0.8]]);
    const wrong: VolumeGeom = { ...geom, direction: [OBLIQUE[0], OBLIQUE[3], OBLIQUE[6], OBLIQUE[1], OBLIQUE[4], OBLIQUE[7], OBLIQUE[2], OBLIQUE[5], OBLIQUE[8]] };
    const v = sampleSurfaceValues(pts, { scalars, geom: wrong, unit: "HU" });
    // ずれた位置を読む（外へ出れば NaN）。正しい値に 0.01 以内で一致する頂点が 1 つも無い。
    const matches = [0, 1].filter((i) => Math.abs(v[i] - F([pts[i * 3], pts[i * 3 + 1], pts[i * 3 + 2]])) < 0.01);
    expect(matches.length).toBe(0);
  });
  it("ボリュームの外は NaN（0 や空気の値で埋めない）", () => {
    const { geom, scalars } = makeVolume(IDENT);
    const v = sampleSurfaceValues([1000, 1000, 1000, geom.origin[0] - 1, geom.origin[1], geom.origin[2]], { scalars, geom, unit: "HU" });
    expect(Number.isNaN(v[0])).toBe(true);
    expect(Number.isNaN(v[1])).toBe(true);
  });
  it("スライス 1 枚のボリュームでも端で落ちない", () => {
    const geom: VolumeGeom = { dims: [3, 3, 1], spacing: [1, 1, 1], origin: [0, 0, 0], direction: IDENT };
    const scalars = Float32Array.from({ length: 9 }, (_, i) => i);
    const v = sampleSurfaceValues([1, 1, 0, 1, 1, 0.5], { scalars, geom, unit: "" });
    expect(v[0]).toBeCloseTo(4, 5);
    expect(Number.isNaN(v[1])).toBe(true);
  });
});

describe("autoRange / countFinite / isUsableRange", () => {
  it("有限値だけで範囲を取り、NaN は無視する", () => {
    expect(autoRange([NaN, 3, -2, Infinity, 9])).toEqual([-2, 9]);
    expect(countFinite([NaN, 3, -2, Infinity, 9])).toBe(3);
  });
  it("有限値が無い・全部同じ値なら null（退化した範囲を作らない）", () => {
    expect(autoRange([NaN, NaN])).toBeNull();
    expect(autoRange([4, 4, 4])).toBeNull();
    expect(autoRange([])).toBeNull();
  });
  it("手入力の範囲は有限で下端 < 上端", () => {
    expect(isUsableRange([0, 1])).toBe(true);
    expect(isUsableRange([1, 1])).toBe(false);
    expect(isUsableRange([2, 1])).toBe(false);
    expect(isUsableRange([NaN, 1])).toBe(false);
  });
});
