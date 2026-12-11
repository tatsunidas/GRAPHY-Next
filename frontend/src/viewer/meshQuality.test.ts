/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";

import { meshStats, processMesh, stlBytes } from "./meshQuality";

const R = 20;
const C = [5, -7, 100];

/** 正八面体を n 分割して球へ投影した閉じた面（頂点は共有）。測る側の実装は使わない。 */
function sphere(n: number): { points: Float32Array; tris: Uint32Array } {
  const ids = new Map<string, number>();
  const pts: number[] = [];
  const tris: number[] = [];
  const vertex = (x: number, y: number, z: number): number => {
    const key = `${x},${y},${z}`;
    let id = ids.get(key);
    if (id === undefined) {
      id = pts.length / 3;
      ids.set(key, id);
      const l = Math.hypot(x, y, z);
      pts.push(C[0] + (R * x) / l, C[1] + (R * y) / l, C[2] + (R * z) / l);
    }
    return id;
  };
  for (const sx of [1, -1]) for (const sy of [1, -1]) for (const sz of [1, -1]) {
    const v = (i: number, j: number) => vertex(sx * i, sy * j, sz * (n - i - j));
    const add = (a: number, b: number, c: number) => (sx * sy * sz > 0 ? tris.push(a, b, c) : tris.push(a, c, b));
    for (let i = 0; i < n; i++) for (let j = 0; i + j < n; j++) {
      add(v(i, j), v(i + 1, j), v(i, j + 1));
      if (i + j < n - 1) add(v(i + 1, j), v(i + 1, j + 1), v(i, j + 1));
    }
  }
  return { points: Float32Array.from(pts), tris: Uint32Array.from(tris) };
}

/** STL の読み込み結果の形（三角形ごとに頂点が重複）。 */
function soup(m: { points: Float32Array; tris: Uint32Array }) {
  const points = new Float32Array(m.tris.length * 3);
  m.tris.forEach((v, i) => points.set(m.points.subarray(v * 3, v * 3 + 3), i * 3));
  return { points, tris: Uint32Array.from(m.tris, (_, i) => i) };
}

const maxRadiusError = (p: Float32Array): number => {
  let m = 0;
  for (let i = 0; i < p.length; i += 3) m = Math.max(m, Math.abs(Math.hypot(p[i] - C[0], p[i + 1] - C[1], p[i + 2] - C[2]) - R));
  return m;
};

const TRUE_VOLUME = (4 / 3) * Math.PI * R ** 3;

describe("processMesh", () => {
  const input = sphere(40); // 12800 三角形

  it("前提: 合成の球は閉じていて、体積は 4/3πr³ に近い", () => {
    const s = meshStats(input);
    expect(s.triangles).toBe(12800);
    expect(s.closed).toBe(true);
    expect(s.volumeMm3! / TRUE_VOLUME).toBeGreaterThan(0.995);
  });

  it("50 % に間引くと、数が指定どおりで、閉じたまま形が保たれる", async () => {
    const out = (await processMesh({ ...input }, { keepPercent: 50, smoothing: "none" }))!;
    expect(Math.abs(out.after.triangles - 6400)).toBeLessThanOrEqual(128);
    expect(out.after.closed).toBe(true);
    expect(maxRadiusError(out.points)).toBeLessThan(1);
    expect(Math.abs(out.after.volumeMm3! / out.before.volumeMm3! - 1)).toBeLessThan(0.01);
  });

  it("頂点が重複した STL の形でも、穴が開かない", async () => {
    const out = (await processMesh(soup(input), { keepPercent: 25, smoothing: "none" }))!;
    expect(out.before.triangles).toBe(12800);
    expect(out.after.triangles).toBeLessThanOrEqual(3300);
    expect(out.after.closed).toBe(true);
    expect(maxRadiusError(out.points)).toBeLessThan(1);
  });

  it("面積 0 の三角形を含む閉じた面（STL にありうる）は、閉じたまま扱う", async () => {
    // 立方体の 1 辺 (0,1) に中点 8 を入れ、片側の面だけを分割して、面積 0 の三角形 (0,8,1) で閉じる。
    const points = Float32Array.from([0, 0, 0, 2, 0, 0, 2, 2, 0, 0, 2, 0, 0, 0, 2, 2, 0, 2, 2, 2, 2, 0, 2, 2, 1, 0, 0]);
    const tris = Uint32Array.from([
      0, 3, 2, 0, 2, 1, 4, 5, 6, 4, 6, 7,
      0, 8, 5, 8, 1, 5, 0, 5, 4, 0, 1, 8,
      1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7,
    ]);
    const out = (await processMesh(soup({ points, tris }), { keepPercent: 100, smoothing: "none" }))!;
    expect(out.before.closed).toBe(true);
    expect(out.before.volumeMm3).toBeCloseTo(8, 6);
    expect(out.before.triangles).toBe(tris.length / 3);
  });

  it("100 %・平滑化なしは、三角形数と体積が変わらない", async () => {
    const out = (await processMesh(soup(input), { keepPercent: 100, smoothing: "none" }))!;
    expect(out.after).toEqual(out.before);
    expect(out.after.triangles).toBe(12800);
  });

  it("平滑化は三角形数を変えず、頂点を動かす", async () => {
    const rough = { points: Float32Array.from(input.points, (v, i) => v + ((i * 7919) % 11) * 0.05 - 0.25), tris: input.tris };
    for (const smoothing of ["standard", "strong"] as const) {
      const out = (await processMesh(rough, { keepPercent: 100, smoothing }))!;
      expect(out.after.triangles).toBe(12800);
      expect(out.after.areaMm2).toBeLessThan(out.before.areaMm2);
    }
  });

  it("開いた面は体積を出さない", () => {
    const open = meshStats({ points: input.points, tris: input.tris.subarray(0, input.tris.length - 3) });
    expect(open.closed).toBe(false);
    expect(open.volumeMm3).toBeUndefined();
  });

  it("STL の大きさ", () => expect(stlBytes(1000)).toBe(50084));
});
