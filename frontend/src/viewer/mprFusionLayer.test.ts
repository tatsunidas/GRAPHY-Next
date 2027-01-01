/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 前景の値を患者座標の 1 次式にして、幾何の誤りが数値のずれになるようにする。
import { describe, expect, it, vi } from "vitest";

vi.mock("@cornerstonejs/core", () => ({ Enums: { Events: { IMAGE_RENDERED: "r", CAMERA_MODIFIED: "c" } } }));

import { computeFusionSlice, type FusionVolume } from "./fusionEngine";
import { fusionTransform } from "./fusionGeometry";
import { compositeFusion, foregroundValueAt, prepareSectionVolume, sampleForegroundSection } from "./mprFusionLayer";
import type { Section, Vec3 } from "./mprMaskGeometry";
import { ZERO_ADJUST } from "./regTransform";

const field = (p: ArrayLike<number>) => 1000 + 2 * p[0] + 3 * p[1] + 5 * p[2];
const W = 24, H = 20, SX = 1.5, SY = 2, SZ = 3, NZ = 10;
const ORIGIN: Vec3 = [-17, -11, 4];
const IOP: FusionVolume["iop"] = [1, 0, 0, 0, 1, 0];

/** shear は 1 枚ごとの面内 (y) のずれ mm。 */
function fg(shear = 0): FusionVolume {
  return {
    iop: IOP, pixelSpacingCol: SX, pixelSpacingRow: SY, cols: W, rows: H,
    slices: Array.from({ length: NZ }, (_, k) => {
      const ipp: Vec3 = [ORIGIN[0], ORIGIN[1] + k * shear, ORIGIN[2] + k * SZ];
      const pixels = new Float32Array(W * H);
      for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
        pixels[j * W + i] = (field([ipp[0] + i * SX, ipp[1] + j * SY, ipp[2]]) - 10) / 0.5;
      }
      return { ipp, pixels, slope: 0.5, intercept: 10 };
    }),
  };
}

const oblique: Section = {
  origin: [-5, 0, 12],
  du: [0.6 * 0.8, 0, 0.8 * 0.8],
  dv: [-0.8 * 0.6 * 0.5, 0.8, 0.6 * 0.6 * 0.5],
};
const sections: Record<string, Section> = {
  axial: { origin: [-6, -3, 13.4], du: [0.7, 0, 0], dv: [0, 0.7, 0] },
  sagittal: { origin: [0.3, -4, 10], du: [0, 0.6, 0], dv: [0, 0, 0.6] },
  coronal: { origin: [-8, 2.2, 10], du: [0.8, 0, 0], dv: [0, 0, 0.5] },
  oblique,
};
const pixelWorld = (s: Section, x: number, y: number) => [0, 1, 2].map((q) => s.origin[q] + (x + 0.5) * s.du[q] + (y + 0.5) * s.dv[q]);

/** 面内・法線方向の補間が効く範囲（端の半画素の外側は近い値で埋めるので除く）。 */
function inside(p: number[], shear: number): boolean {
  const k = (p[2] - ORIGIN[2]) / SZ;
  const i = (p[0] - ORIGIN[0]) / SX;
  const j = (p[1] - ORIGIN[1] - k * shear) / SY;
  return i >= 0 && i <= W - 1 && j >= 0 && j <= H - 1 && k >= 0 && k <= NZ - 1;
}

describe("断面の前景の値", () => {
  for (const shear of [0, 1.25]) {
    it(`3 面と斜めの断面で、患者座標の式どおりになる（面内のずれ ${shear} mm／枚）`, () => {
      const source = prepareSectionVolume(fg(shear))!;
      for (const [name, s] of Object.entries(sections)) {
        const values = sampleForegroundSection(source, s, 30, 20, null);
        let checked = 0;
        for (let y = 0; y < 20; y++) for (let x = 0; x < 30; x++) {
          const p = pixelWorld(s, x, y);
          if (!inside(p, shear)) continue;
          checked++;
          expect(values[y * 30 + x], `${name} ${x},${y}`).toBeCloseTo(field(p), 2);
        }
        expect(checked, name).toBeGreaterThan(100);
      }
    });
  }

  it("前景の外は NaN（0 にしない）。端の半スライスまでは端の値", () => {
    const source = prepareSectionVolume(fg())!;
    const at = (x: number, y: number, z: number) => foregroundValueAt(source, [x, y, z], null);
    const zLast = ORIGIN[2] + (NZ - 1) * SZ;
    expect(at(0, 0, ORIGIN[2] - SZ)).toBeNaN();
    expect(at(0, 0, zLast + SZ)).toBeNaN();
    expect(at(ORIGIN[0] - SX, 0, 10)).toBeNaN();
    expect(at(0, ORIGIN[1] + H * SY, 10)).toBeNaN();
    expect(at(0, 0, zLast + SZ * 0.4)).toBeCloseTo(field([0, 0, zLast]), 2);
  });

  it("傾きの無い前景では、2D の重ね合わせと同じ値（位置合わせを掛けても）", () => {
    const volume = fg();
    const source = prepareSectionVolume(volume)!;
    const s = sections.axial;
    const bg = {
      iop: [1, 0, 0, 0, 1, 0] as FusionVolume["iop"], ipp: pixelWorld(s, 0, 0) as Vec3,
      pixelSpacingCol: 0.7, pixelSpacingRow: 0.7, cols: 30, rows: 20,
    };
    const skeleton = {
      iop: IOP, pixelSpacingCol: SX, pixelSpacingRow: SY, cols: W, rows: H,
      zSpatialByZ: new Map(volume.slices.map((x, i) => [i, x.ipp])),
    };
    const xf = fusionTransform(skeleton, { ...ZERO_ADJUST, tx: 4, ty: -3, rz: 7 }, null);
    expect(xf).not.toBeNull();
    const two = computeFusionSlice(volume, bg, xf);
    const mine = sampleForegroundSection(source, s, 30, 20, xf);
    let n = 0;
    for (let i = 0; i < two.length; i++) {
      if (Number.isNaN(two[i]) || Number.isNaN(mine[i])) continue;
      n++;
      expect(mine[i]).toBeCloseTo(two[i], 2);
    }
    expect(n).toBeGreaterThan(300);
    // 負例: 位置合わせを外すと値が変わる
    const none = sampleForegroundSection(source, s, 30, 20, null);
    expect(Math.abs(none[310] - mine[310])).toBeGreaterThan(1);
  });

  it("係数は値に 1 回だけ掛かる", () => {
    const source = prepareSectionVolume(fg())!;
    const s = sections.axial;
    const raw = sampleForegroundSection(source, s, 10, 10, null);
    const suv = sampleForegroundSection(source, s, 10, 10, null, 0.001);
    expect(suv[55]).toBeCloseTo(raw[55] * 0.001, 6);
    expect(suv[55]).not.toBeCloseTo(raw[55] * 0.001 * 0.001, 6);
  });
});

describe("compositeFusion", () => {
  it("透明な画素は背景のまま。重ね方ごとの式と濃さ", () => {
    const over = new Uint8ClampedArray([200, 100, 0, 255, 9, 9, 9, 0]);
    const run = (blend: "normal" | "difference" | "multiply") => {
      const base = new Uint8ClampedArray([100, 100, 100, 255, 100, 100, 100, 255]);
      expect(compositeFusion(base, over, 0.5, blend)).toBe(1);
      return Array.from(base);
    };
    expect(run("normal")).toEqual([150, 100, 50, 255, 100, 100, 100, 255]);
    expect(run("difference")).toEqual([100, 50, 100, 255, 100, 100, 100, 255]);
    // (100·200/255 = 78.4, 100·100/255 = 39.2, 0) を濃さ 0.5 で背景と混ぜる
    expect(run("multiply")).toEqual([89, 70, 50, 255, 100, 100, 100, 255]);
  });
});
