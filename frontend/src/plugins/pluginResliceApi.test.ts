import { describe, expect, it, vi } from "vitest";

const origin = { unit: "BQML", scale: 1 };
vi.mock("./pluginVolumeOrigin", () => ({ modalityOriginOf: () => origin }));

import { makeVolume } from "../viewer/regGeometry";
import { reslicePluginVolume, savePluginReslice, type ResliceDeps } from "./pluginResliceApi";
import type { PluginResliceSpec, PluginVolume, PluginVolumeSeriesRequest } from "./pluginTypes";

type V = [number, number, number];
/** 真値（患者座標の一次式）。補間は一次式を厳密に再現するので、幾何の誤りが値に出る。 */
const f = (x: number, y: number, z: number) => 2 * x - 3 * y + 0.5 * z + 100;

/** `step` を傾けるとガントリ傾斜の格子になる。 */
function volume(step: V = [0, 0, 2], value: (p: V, idx: V) => number = (p) => f(...p)): PluginVolume {
  const dims: V = [40, 40, 30];
  const ipp: V = [-20, -20, -30];
  const data = new Float32Array(dims[0] * dims[1] * dims[2]);
  for (let k = 0; k < dims[2]; k++) for (let j = 0; j < dims[1]; j++) for (let i = 0; i < dims[0]; i++) {
    const p: V = [ipp[0] + i + step[0] * k, ipp[1] + j + step[1] * k, ipp[2] + step[2] * k];
    data[(k * dims[1] + j) * dims[0] + i] = value(p, [i, j, k]);
  }
  const g = makeVolume(data, dims, [1, 0, 0, 0, 1, 0], ipp, 1, 1, step);
  return {
    data, dims, spacing: [...g.spacing] as V,
    indexToWorld: Array.from(g.indexToWorld), worldToIndex: Array.from(g.worldToIndex),
    ipp, iop: [1, 0, 0, 0, 1, 0], sliceStep: step, frameOfReferenceUid: "1.2", modality: "PT", unit: "BQML",
    sliceThickness: 2, seriesUid: "S", studyUid: "T",
  };
}

const deps = (vol: PluginVolume, open = true): ResliceDeps => ({ load: async () => vol, isOpen: () => open, mode: async () => "standalone" });
const oblique: PluginResliceSpec = {
  source: { seriesUid: "S" },
  plane: { origin: [0, 0, 0], normal: [1 / 3, 2 / 3, 2 / 3] },
  fovMm: [30, 24],
};

async function run(vol: PluginVolume, spec: PluginResliceSpec): Promise<PluginVolume> {
  const out = await reslicePluginVolume(deps(vol), spec);
  if ("error" in out) throw new Error(out.error);
  return out;
}
const worldOf = (v: PluginVolume, i: number, j: number, k: number): V => {
  const m = v.indexToWorld;
  return [0, 1, 2].map((r) => m[r * 4] * i + m[r * 4 + 1] * j + m[r * 4 + 2] * k + m[r * 4 + 3]) as V;
};

describe("プラグインの斜断面", () => {
  it.each([["直交の格子", [0, 0, 2] as V], ["傾いた撮像の格子", [0, 0.5, 2] as V]])("各画素の値は、返った格子の位置の真値と一致する（%s）", async (_, step) => {
    const out = await run(volume(step), oblique);
    expect(out.dims).toEqual([30, 24, 1]);
    let checked = 0;
    for (let j = 0; j < out.dims[1]; j++) for (let i = 0; i < out.dims[0]; i++) {
      const v = out.data[j * out.dims[0] + i];
      if (Number.isNaN(v)) continue;
      expect(Math.abs(v - f(...worldOf(out, i, j, 0)))).toBeLessThan(2e-3);
      checked++;
    }
    expect(checked).toBeGreaterThan(500);
  });

  it("返る worldToIndex は indexToWorld の逆", async () => {
    const out = await run(volume(), { ...oblique, slab: { numSlices: 3, thicknessMm: 2, gapMm: 1, mode: "MEAN" } });
    const p = worldOf(out, 4, 5, 2);
    const w = out.worldToIndex;
    const back = [0, 1, 2].map((r) => w[r * 4] * p[0] + w[r * 4 + 1] * p[1] + w[r * 4 + 2] * p[2] + w[r * 4 + 3]);
    back.forEach((v, q) => expect(v).toBeCloseTo([4, 5, 2][q], 6));
  });

  it("元のスライスと同じ平面なら、そのスライスと一致する（端の画素も）", async () => {
    const vol = volume();
    const out = await run(vol, { source: { seriesUid: "S" }, plane: { origin: [-0.5, -0.5, -10], normal: [0, 0, 1], rowDir: [1, 0, 0] }, fovMm: [40, 40] });
    expect(Array.from(out.data)).toEqual(Array.from(vol.data.subarray(10 * 1600, 11 * 1600)));
  });

  it("厚みの MAX は、厚みの中の 1 点を拾い、外の点は拾わない", async () => {
    const hot = volume([0, 0, 2], (_, [i, j, k]) => (i === 20 && j === 20 && k === 17 ? 1000 : 0));
    const at = (offsetMm: number) => run(hot, {
      source: { seriesUid: "S" },
      plane: { origin: [0, 0, 4 - offsetMm], normal: [0, 0, 1], rowDir: [1, 0, 0] },
      fovMm: [5, 5],
      slab: { numSlices: 1, thicknessMm: 10, gapMm: 0, mode: "MAX" },
    }).then((o) => Math.max(...o.data));
    expect(await at(4)).toBeGreaterThan(400);
    expect(await at(8)).toBe(0);
  });

  // 外に出る点が、厚みの先頭に来る端（下）と末尾に来る端（上）の両方を見る。
  it.each([-30, 28])("画像の外は NaN。厚みが一部だけ外に出る画素も NaN（z=%s）", async (z) => {
    const spec: PluginResliceSpec = { source: { seriesUid: "S" }, plane: { origin: [0, 0, z], normal: [0, 0, 1], rowDir: [1, 0, 0] }, fovMm: [5, 5] };
    expect((await run(volume(), spec)).data.some(Number.isNaN)).toBe(false);
    const out = await run(volume(), { ...spec, slab: { numSlices: 1, thicknessMm: 6, gapMm: 0, mode: "MAX" } });
    expect(out.data.every(Number.isNaN)).toBe(true);
  });

  it.each<[string, Partial<PluginResliceSpec>]>([
    ["法線の長さ 0", { plane: { origin: [0, 0, 0], normal: [0, 0, 0] } }],
    ["NaN の座標", { plane: { origin: [NaN, 0, 0], normal: [0, 0, 1] } }],
    ["直交しない rowDir", { plane: { origin: [0, 0, 0], normal: [0, 0, 1], rowDir: [1, 0, 0.1] } }],
    ["視野 0", { fovMm: [0, 10] }],
    ["大きすぎる出力", { fovMm: [1e6, 1e6] }],
  ])("断る: %s", async (_, patch) => {
    expect(await reslicePluginVolume(deps(volume()), { ...oblique, ...patch })).toHaveProperty("error");
  });

  it("開いていないシリーズは断る", async () => {
    expect(await reslicePluginVolume(deps(volume(), false), oblique)).toHaveProperty("error");
  });

  it("保存は、校正を割り戻したモダリティ値と元の単位を渡す", async () => {
    const vol = volume();
    let sent: PluginVolumeSeriesRequest | null = null;
    const save = vi.fn(async (r: PluginVolumeSeriesRequest) => { sent = r; return { ok: true }; });
    origin.scale = 0.5;
    const shown = await run(vol, oblique);
    expect(await savePluginReslice(deps(vol), save, { ...oblique, background: 0 })).toEqual({ ok: true });
    origin.scale = 1;
    const req = sent!;
    const i = shown.data.findIndex((v) => !Number.isNaN(v));
    expect(req.data[i]).toBeCloseTo(shown.data[i] * 2, 2);
    expect(req.unit).toBe("BQML");
    expect(req.sameFrameOfReference).toBe(true);
    expect(req.grid.iop).toEqual(shown.iop);
    expect(req.grid.ipp).toEqual(shown.ipp);
    expect(req.derivationDescription).toContain("Oblique reslice");
  });

  it("web 版は保存せず desktop-only を返す", async () => {
    const save = vi.fn();
    const web: ResliceDeps = { ...deps(volume()), mode: async () => "web" };
    expect(await savePluginReslice(web, save, oblique)).toEqual({ ok: false, error: "desktop-only" });
    expect(save).not.toHaveBeenCalled();
  });

  it("要求が誤っていれば保存を呼ばない", async () => {
    const save = vi.fn();
    expect(await savePluginReslice(deps(volume()), save, { ...oblique, fovMm: [-1, 1] })).toMatchObject({ ok: false });
    expect(save).not.toHaveBeenCalled();
  });
});
