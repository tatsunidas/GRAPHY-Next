import { CONSTANTS } from "@cornerstonejs/core";
import { describe, expect, it } from "vitest";
import { colorAt, ctfPoints3D, otfPoints3D, parseUserLut, presetToUserLut, profileAt, serializeUserLut, toRelative } from "./lutProfile";
import { parseViewportPreset } from "./vrPreset";

// 実データ（Cornerstone の VIEWPORT_PRESETS）で、プリセット → LUT の変換が、プリセットの色・不透明度を保つことを確かめる。
const names: string[] = ((CONSTANTS as unknown as { VIEWPORT_PRESETS: { name: string }[] }).VIEWPORT_PRESETS ?? []).map((p) => p.name);

const lerp = (pts: { x: number; v: number[] }[], x: number): number[] => {
  if (x <= pts[0].x) return pts[0].v;
  if (x >= pts[pts.length - 1].x) return pts[pts.length - 1].v;
  let i = 1;
  while (pts[i].x < x) i++;
  const a = pts[i - 1];
  const b = pts[i];
  const t = b.x === a.x ? 1 : (x - a.x) / (b.x - a.x);
  return a.v.map((q, k) => q + (b.v[k] - q) * t);
};

describe("VR プリセット → LUT（共通化）", () => {
  it("プリセットを読める（Cornerstone の 26 種＋本体の 2 種）", () => {
    expect(names.length).toBe(28);
  });

  it("CT-Bone: 手計算の値（実データ）。色の中心の位置は、プリセットの x のまま", () => {
    const p = parseViewportPreset("CT-Bone")!;
    expect(p.color.map((c) => c.x)).toEqual([-3024, -16.4458, 641.385, 3071]);
    const lut = presetToUserLut(p.color, p.opacity, "CT-Bone");
    expect(lut.palette.smooth).toBe(true);
    expect(lut.palette.centers).toEqual([-3024, -16.4458, 641.385, 3071]); // 等幅の帯の中点ではない
    expect(lut.palette.colors).toEqual([[0, 0, 0], [186, 65, 77], [231, 208, 141], [255, 255, 255]]); // 0.729412×255 など
    expect(lut.palette.bounds).toEqual([(-3024 - 16.4458) / 2, (-16.4458 + 641.385) / 2, (641.385 + 3071) / 2]);
    const lo = -1024;
    const hi = 3000;
    expect(colorAt(lut.palette, -16.4458, lo, hi)).toEqual([186, 65, 77]);
    expect(colorAt(lut.palette, 641.385, lo, hi)).toEqual([231, 208, 141]);
    const mid = colorAt(lut.palette, (-16.4458 + 641.385) / 2, lo, hi); // 2 点の中点: 平均（186+231)/2=208.5, (65+208)/2=136.5, (77+141)/2=109
    expect(Math.abs(mid[0] - 208.5)).toBeLessThanOrEqual(1);
    expect(Math.abs(mid[1] - 136.5)).toBeLessThanOrEqual(1);
    expect(mid[2]).toBe(109);
    // 不透明度: 点のまま（-16.4458 で 0、641.385 で 0.715686、3071 で 0.705882）
    expect(profileAt(lut.shapes, -16.4458)).toBe(0);
    expect(profileAt(lut.shapes, 641.385)).toBeCloseTo(0.715686, 9);
    expect(profileAt(lut.shapes, 3071)).toBeCloseTo(0.705882, 9);
    expect(profileAt(lut.shapes, (-16.4458 + 641.385) / 2)).toBeCloseTo(0.715686 / 2, 6);
  });

  it("負例: 等幅の帯（中心＝帯の中点）に戻すと、プリセットの色から大きくずれる（中心の位置を直接持つ意味）", () => {
    const p = parseViewportPreset("CT-Bone")!;
    const lut = presetToUserLut(p.color, p.opacity, "CT-Bone");
    const { centers: _c, ...noCenters } = lut.palette;
    void _c;
    const approx = colorAt(noCenters, -16.4458, -1024, 3000);
    const exact = colorAt(lut.palette, -16.4458, -1024, 3000);
    expect(Math.max(...exact.map((v, k) => Math.abs(v - approx[k])))).toBeGreaterThan(20);
  });

  for (const name of names) {
    it(`${name}: 色の点・不透明度の点が保たれる。3D の色関数・不透明度関数がプリセットのデータと一致（旧経路と同じ）`, () => {
      const p = parseViewportPreset(name);
      expect(p).not.toBeNull();
      const lut = presetToUserLut(p!.color, p!.opacity, name);
      expect(lut.palette.colors).toHaveLength(p!.color.length);
      expect(lut.palette.centers).toHaveLength(p!.color.length);
      expect((lut.shapes[0] as { pts: unknown[] }).pts).toHaveLength(p!.opacity.length);
      // 範囲は、色の点の端より内側（ボリュームの値域に相当）
      const lo = p!.color[0].x + (p!.color[p!.color.length - 1].x - p!.color[0].x) * 0.1;
      const hi = p!.color[p!.color.length - 1].x - (p!.color[p!.color.length - 1].x - p!.color[0].x) * 0.1;
      const direct = p!.color.map((c) => ({ x: c.x, v: [c.r * 255, c.g * 255, c.b * 255] }));
      const op = p!.opacity.map((o) => ({ x: o.x, v: [o.o] }));
      const ctf = ctfPoints3D(lut, lo, hi);
      const otf = otfPoints3D(lut, lo, hi);
      // vtk は点の間を線形補間する。その補間で、直接のデータと比べる
      const ctfPts = Array.from({ length: ctf.length / 4 }, (_, i) => ({ x: ctf[i * 4], v: [ctf[i * 4 + 1] * 255, ctf[i * 4 + 2] * 255, ctf[i * 4 + 3] * 255] }));
      const otfPts = Array.from({ length: otf.length / 2 }, (_, i) => ({ x: otf[i * 2], v: [otf[i * 2 + 1]] }));
      for (let k = 0; k <= 200; k++) {
        const x = lo + ((hi - lo) * k) / 200;
        const a = lerp(ctfPts, x);
        const b = lerp(direct, x);
        for (let q = 0; q < 3; q++) expect(Math.abs(a[q] - b[q])).toBeLessThanOrEqual(1.01); // 色は整数に丸める（0.5）＋補間
        expect(Math.abs(lerp(otfPts, x)[0] - lerp(op, x)[0])).toBeLessThan(1e-6);
      }
    });
  }

  it("保存して読み戻せる（中心を保つ）。相対値にしても中心が換算される", () => {
    const p = parseViewportPreset("CT-Fat")!;
    const lut = { ...presetToUserLut(p.color, p.opacity, "CT-Fat"), id: "abcd1234" };
    const back = parseUserLut(serializeUserLut(lut))!;
    expect(back.palette.centers).toEqual(lut.palette.centers);
    expect(back.palette.colors).toEqual(lut.palette.colors);
    const rel = toRelative({ ...lut, axis: { mode: "absolute", unit: "HU" } }, -1000, 3000);
    expect(rel.palette.centers![0]).toBeCloseTo(0, 9); // -1000 → 0
    expect(rel.palette.centers![rel.palette.centers!.length - 1]).toBeCloseTo((2952 + 1000) / 4000, 9);
  });

  it("DTI-FA-Brain: 同じ x が続く色の点は、境界が潰れないよう微小量ずらす（増加になる）", () => {
    const p = parseViewportPreset("DTI-FA-Brain")!;
    const lut = presetToUserLut(p.color, p.opacity, "DTI-FA-Brain");
    const c = lut.palette.centers!;
    for (let i = 1; i < c.length; i++) expect(c[i]).toBeGreaterThan(c[i - 1]);
    for (let i = 1; i < lut.palette.bounds.length; i++) expect(lut.palette.bounds[i]).toBeGreaterThan(lut.palette.bounds[i - 1]);
    expect(parseUserLut(serializeUserLut({ ...lut, id: "abcd1234" }))).not.toBeNull();
  });
});
