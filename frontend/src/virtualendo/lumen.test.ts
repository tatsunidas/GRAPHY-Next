/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";
import type { ResliceVolume, Vec3 } from "../viewer/reslice";
import { lumenOpacity, suggestLumen } from "./lumen";
import { WALL_COLORS, wallLut } from "./lumen";

/** x < 10 が内腔（値 inside）、それ以外が軟部（+40）の 20³。 */
function vol(inside: number): ResliceVolume {
  const n = 20;
  const data = new Float32Array(n * n * n);
  for (let z = 0; z < n; z++) for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) data[x + n * (y + n * z)] = x < 10 ? inside : 40;
  return { data, dimensions: [n, n, n], spacing: [1, 1, 1], origin: [0, 0, 0], direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
}
const inLumen: Vec3[] = [[3, 5, 5], [4, 10, 10], [5, 15, 15]];

describe("lumen", () => {
  it("空気の内腔: 種類は空気、境目は内腔と軟部の中間", () => {
    expect(suggestLumen(vol(-1000), inLumen)).toEqual({ kind: "air", threshold: -480 });
  });
  it("造影の内腔: 種類は造影、境目は内腔と軟部の中間", () => {
    expect(suggestLumen(vol(400), inLumen)).toEqual({ kind: "contrast", threshold: 220 });
  });
  it("経路が無ければ null。外れた点が混じっても中央値で決まる", () => {
    expect(suggestLumen(vol(-1000), [])).toBeNull();
    expect(suggestLumen(vol(-1000), [...inLumen, [15, 5, 5]])?.kind).toBe("air");
  });
  it("不透明度: 空気は境目より下が透明・上が不透明。造影は逆（負例つき）", () => {
    const at = (pts: { value: number; opacity: number }[], v: number) => {
      const i = pts.findIndex((p) => p.value >= v);
      const [a, b] = [pts[i - 1], pts[i]];
      return a.opacity + ((b.opacity - a.opacity) * (v - a.value)) / (b.value - a.value);
    };
    const air = lumenOpacity({ kind: "air", threshold: -480 }, [-1000, 3000]);
    expect(at(air, -900)).toBe(0);
    expect(at(air, 40)).toBe(1);
    expect(at(air, -480)).toBeCloseTo(0.5, 6);
    const ct = lumenOpacity({ kind: "contrast", threshold: 220 }, [-1000, 3000]);
    expect(at(ct, 400)).toBe(0);
    expect(at(ct, 40)).toBe(1);
    expect(air.every((p, i) => i === 0 || p.value > air[i - 1].value)).toBe(true);
  });
});

describe("wallLut", () => {
  it("黒から指定の色への 256 段。色みの比は全段で同じ", () => {
    const l = wallLut("#F0A050")!;
    expect([l.r.length, l.g.length, l.b.length]).toEqual([256, 256, 256]);
    expect([l.r[0], l.g[0], l.b[0]]).toEqual([0, 0, 0]);
    expect([l.r[255], l.g[255], l.b[255]]).toEqual([0xf0, 0xa0, 0x50]);
    expect(l.r[128]).toBe(Math.round((0xf0 * 128) / 255));
    for (let i = 1; i < 256; i++) expect(l.r[i]).toBeGreaterThanOrEqual(l.r[i - 1]);
  });
  it("色なし・読めない色は null（濃淡のまま）", () => {
    expect(wallLut(null)).toBeNull();
    expect(wallLut("red")).toBeNull();
    expect(wallLut("#12345")).toBeNull();
  });
  it("候補: グレーは色なし、ほかは読める色", () => {
    expect(WALL_COLORS[0]).toEqual({ key: "gray", hex: null });
    for (const c of WALL_COLORS.slice(1)) expect(wallLut(c.hex)).not.toBeNull();
  });
});
