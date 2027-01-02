import { describe, expect, it } from "vitest";
import { baseSliceRgba, composeOrthoSlice, orthoSliceGrid } from "./fusionOrtho";
import type { VolumeGeom } from "./labelVolume";
import { prepareSectionVolume, type SectionFusion } from "./mprFusionLayer";

const geom: VolumeGeom = { dims: [5, 9, 3], spacing: [2, 1, 4], origin: [10, -20, 30], direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] };

describe("orthoSliceGrid", () => {
  it("面は端のボクセルの外縁までを患者座標で張る", () => {
    for (const axis of [0, 1, 2] as const) {
      const g = orthoSliceGrid(geom, axis, 1)!;
      const [u, v] = [0, 1, 2].filter((a) => a !== axis);
      const corner = (x: number, y: number) => [0, 1, 2].map((i) => g.section.origin[i] + x * g.section.du[i] + y * g.section.dv[i]);
      const want = [0, 1, 2].map((a) => geom.origin[a] + (a === axis ? 1 : -0.5) * geom.spacing[a]);
      expect(corner(0, 0)).toEqual(want);
      const far = [...want];
      far[u] += geom.dims[u] * geom.spacing[u];
      far[v] += geom.dims[v] * geom.spacing[v];
      corner(g.width, g.height).forEach((c, i) => expect(c).toBeCloseTo(far[i], 9));
    }
  });

  it("1 ボクセルしかない向きは作らない", () => {
    expect(orthoSliceGrid({ ...geom, dims: [1, 9, 3] }, 2, 0)).toBeNull();
  });
});

describe("composeOrthoSlice", () => {
  it("前景の中は濃さで混ぜ、外は下の画像のまま", () => {
    // 下の画像: 値 = 添字 i（色は値をそのまま輝度に）。前景: x=14〜18 だけを覆う一様な値
    const scalars = Float32Array.from({ length: 5 * 9 * 3 }, (_, n) => (n % 5) * 50);
    const grid = orthoSliceGrid(geom, 2, 1)!;
    const base = baseSliceRgba(grid, geom.dims, scalars, (v, rgb) => rgb.fill(v / 255));
    const source = prepareSectionVolume({
      iop: [1, 0, 0, 0, 1, 0], pixelSpacingCol: 4, pixelSpacingRow: 8, cols: 2, rows: 2,
      slices: [30, 34, 38].map((z) => ({ ipp: [14, -20, z] as [number, number, number], pixels: new Int16Array(4).fill(100), slope: 1, intercept: 0 })),
    })!;
    const fusion: SectionFusion = { source, xf: null, scale: 1, window: { center: 100, width: 200 }, lut: null, tone: null, opacity: 0.5, blend: "normal" };
    // jsdom を使わないので ImageData を最小の形で用意する
    (globalThis as { ImageData?: unknown }).ImageData ??= class {
      constructor(public data: Uint8ClampedArray, public width: number, public height: number) {}
    };
    const { rgba, painted } = composeOrthoSlice(grid, base, fusion);
    const at = (x: number) => rgba[(Math.floor(grid.height / 2) * grid.width + x) * 4];
    const baseAt = (x: number) => base[(Math.floor(grid.height / 2) * grid.width + x) * 4];
    expect(at(0)).toBe(baseAt(0));
    const inside = grid.width - 1;
    // 窓 0〜200 の値 100 は灰色 128 前後
    expect(Math.abs(at(inside) - (baseAt(inside) + 127.5) / 2)).toBeLessThanOrEqual(1);
    expect(painted).toBeGreaterThan(0);
    expect(painted).toBeLessThan(grid.width * grid.height);
  });
});
