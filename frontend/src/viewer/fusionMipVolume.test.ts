import { describe, expect, it } from "vitest";
import { foregroundGrid, gridCount, resampleForeground } from "./fusionMipVolume";
import { voxelToWorld, worldToVoxel } from "./labelVolume";
import { prepareSectionVolume } from "./mprFusionLayer";
import { manualAdjustToTransform } from "./regTransform";

const W = 5, H = 4, N = 6;
/** 1 点だけ明るい前景（非対称な位置: i=4, j=1, k=5）。ほかは 1。 */
const source = (zs = [0, 1, 2, 3, 4, 5].map((k) => 10 + 3 * k)) => prepareSectionVolume({
  iop: [1, 0, 0, 0, 1, 0], pixelSpacingCol: 2, pixelSpacingRow: 2.5, cols: W, rows: H,
  slices: zs.map((z, k) => {
    const pixels = new Int16Array(W * H).fill(1);
    if (k === zs.length - 1) pixels[1 * W + 4] = 500;
    return { ipp: [-7, 20, z] as [number, number, number], pixels, slope: 2, intercept: 0 };
  }),
})!;
const brightest = [-7 + 4 * 2, 20 + 1 * 2.5, 10 + 5 * 3];

const argmax = (v: Float32Array) => v.reduce((best, x, i) => (x > v[best] ? i : best), 0);
const worldOfMax = (geom: ReturnType<typeof foregroundGrid>, values: Float32Array) => {
  const i = argmax(values), [nx, ny] = geom.dims;
  return voxelToWorld(geom, i % nx, Math.floor(i / nx) % ny, Math.floor(i / nx / ny));
};

describe("foregroundGrid", () => {
  it("位置合わせが無ければ、前景のボクセルの中心と同じ格子", () => {
    const g = foregroundGrid(source(), null);
    expect(g.dims).toEqual([W, H, N]);
    expect(g.spacing).toEqual([2, 2.5, 3]);
    expect(g.origin).toEqual([-7, 20, 10]);
    expect(g.direction).toEqual([1, 0, 0, 0, 1, 0, 0, 0, 1]);
  });

  it("剛体の位置合わせ（回転＋移動）は、格子の軸も回り、値は補間で薄まらない", async () => {
    const xf = manualAdjustToTransform({ tx: 6, ty: -4, tz: 2, rx: 0, ry: 0, rz: 30 }, [0, 20, 20]);
    const s = source(), g = foregroundGrid(s, xf);
    expect(g.dims).toEqual([W, H, N]);
    const r = (await resampleForeground(s, xf, 1, g))!;
    expect(r.max).toBeCloseTo(1000, 3);
    // 最大の点を位置合わせで前景へ写すと、明るいボクセルの中心
    const p: [number, number, number] = [0, 0, 0];
    xf.mapPoint(...worldOfMax(g, r.values), p);
    p.forEach((v, i) => expect(v).toBeCloseTo(brightest[i], 6));
    // 負例: 位置合わせを掛けない格子では、同じ位置に出ない
    const plain = (await resampleForeground(s, null, 1, foregroundGrid(s, null)))!;
    expect(Math.hypot(...worldOfMax(foregroundGrid(s, null), plain.values).map((v, i) => v - worldOfMax(g, r.values)[i]))).toBeGreaterThan(5);
  });

  it("どんな剛体の位置合わせでも、前景の全ボクセルの中心が格子に入る", () => {
    const s = source();
    for (const [rx, ry, rz] of [[0, 0, 0], [20, -35, 50], [90, 0, 0], [-170, 15, 110]]) {
      const xf = manualAdjustToTransform({ tx: 3, ty: -8, tz: 11, rx, ry, rz }, [5, 5, 5]);
      const g = foregroundGrid(s, xf);
      // 格子の点を前景へ写すと、前景の添字が整数（ボクセルの中心）になる
      for (const [i, j, k] of [[0, 0, 0], [g.dims[0] - 1, g.dims[1] - 1, g.dims[2] - 1]]) {
        const p: [number, number, number] = [0, 0, 0];
        xf.mapPoint(...voxelToWorld(g, i, j, k), p);
        [(p[0] + 7) / 2, (p[1] - 20) / 2.5, (p[2] - 10) / 3].forEach((q) => expect(q).toBeCloseTo(Math.round(q), 6));
      }
      expect(g.dims).toEqual([W, H, N]);
    }
  });

  it("値は係数を 1 回だけ掛ける。前景の外は最小値で、NaN は残さない", async () => {
    const s = source(), g = foregroundGrid(s, null);
    const r = (await resampleForeground(s, null, 0.01, g))!;
    expect([r.min, r.max]).toEqual([expect.closeTo(0.02, 6), expect.closeTo(10, 6)]);
    expect(worldOfMax(g, r.values)).toEqual(brightest);
    expect(r.values.some(Number.isNaN)).toBe(false);
    expect(await resampleForeground(s, null, 1, g, () => true)).toBeNull();
  });

  it("スライス間隔が不均一なら最小の間隔にそろえ、どのスライスも落とさない", () => {
    const g = foregroundGrid(source([0, 2, 8, 10, 12, 20]), null);
    expect(g.spacing[2]).toBe(2);
    expect(g.dims[2]).toBe(11);
    expect(worldToVoxel(g, [-7, 20, 20])[2]).toBeCloseTo(10, 9);
  });

  it("gridCount は端まで覆う", () => {
    expect(gridCount(15, 3)).toBe(6);
    expect(gridCount(15.5, 3)).toBe(7);
    expect(gridCount(0, 3)).toBe(2);
  });
});
