/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";
import { ORTHO_AXES, computePanelLayout } from "../viewer/orthoMpr";
import type { ResliceVolume, Vec3 } from "../viewer/reslice";
import { cellToWorld, clampToVolume, extentAlong, fitView, panBy, sliceIndex, sliceStepMm, snapToSlices, stepCenter, worldToCell, zoomAt } from "./mprPaneGeometry";

/** 軸に沿ったボリューム（0.8×0.8×2.5 mm、100×80×40）。 */
const straight: ResliceVolume = { data: new Float32Array(1), dimensions: [100, 80, 40], spacing: [0.8, 0.8, 2.5], origin: [-40, -30, 10], direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
/** 斜位（z 軸まわり 20°、x 軸まわり 10°）。 */
const rot = (() => {
  const a = (20 * Math.PI) / 180;
  const b = (10 * Math.PI) / 180;
  const rz = [[Math.cos(a), -Math.sin(a), 0], [Math.sin(a), Math.cos(a), 0], [0, 0, 1]];
  const rx = [[1, 0, 0], [0, Math.cos(b), -Math.sin(b)], [0, Math.sin(b), Math.cos(b)]];
  const m = rz.map((r) => [0, 1, 2].map((j) => r[0] * rx[0][j] + r[1] * rx[1][j] + r[2] * rx[2][j]));
  // 列がボクセル軸 i, j, k の向き
  return [m[0][0], m[1][0], m[2][0], m[0][1], m[1][1], m[2][1], m[0][2], m[1][2], m[2][2]];
})();
const oblique: ResliceVolume = { ...straight, direction: rot };
const dist = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

describe("mprPaneGeometry", () => {
  it("全体表示は、面の全体がセルに収まり中央に来る", () => {
    const layout = computePanelLayout(straight, "axial");
    const v = fitView(layout, 600, 400);
    expect(layout.widthPx * v.scale).toBeLessThanOrEqual(600 + 1e-9);
    expect(layout.heightPx * v.scale).toBeLessThanOrEqual(400 + 1e-9);
    expect(Math.min(600 - layout.widthPx * v.scale, 400 - layout.heightPx * v.scale)).toBeCloseTo(0, 6);
    expect(v.tx).toBeCloseTo((600 - layout.widthPx * v.scale) / 2, 9);
  });

  for (const [name, vol] of [["軸に沿ったボリューム", straight], ["斜位のボリューム", oblique]] as const) {
    it(`${name}: セル → 患者座標 → セルが往復し、点は面の上（center の深さ）にある`, () => {
      const center: Vec3 = [3, -7, 55];
      for (const axis of ORTHO_AXES) {
        const layout = computePanelLayout(vol, axis);
        const v = panBy(zoomAt(fitView(layout, 640, 480), 200, 150, 2.5, fitView(layout, 640, 480).scale), 13, -21);
        for (const [x, y] of [[0, 0], [320, 240], [611.5, 17.25]]) {
          const w = cellToWorld(layout, v, center, x, y);
          expect(dot(w, layout.normal)).toBeCloseTo(dot(center, layout.normal), 9);
          const back = worldToCell(layout, v, w);
          expect(back[0]).toBeCloseTo(x, 6);
          expect(back[1]).toBeCloseTo(y, 6);
        }
      }
    });

    it(`${name}: セルの 1 px の移動は、患者座標で pxSpacing / scale mm`, () => {
      const layout = computePanelLayout(vol, "coronal");
      const v = fitView(layout, 500, 500);
      const c: Vec3 = [0, 0, 50];
      const a = cellToWorld(layout, v, c, 100, 100);
      const b = cellToWorld(layout, v, c, 101, 100);
      expect(dist(a, b)).toBeCloseTo(layout.pxSpacing / v.scale, 9);
    });
  }

  it("面の向き: 軸位は画面の右が患者の左（+X）・下が後ろ（+Y）、冠状と矢状は上が頭側（+Z）", () => {
    const c: Vec3 = [0, 0, 50];
    const at = (axis: "axial" | "coronal" | "sagittal") => {
      const layout = computePanelLayout(straight, axis);
      const v = fitView(layout, 400, 400);
      const o = cellToWorld(layout, v, c, 200, 200);
      const r = cellToWorld(layout, v, c, 210, 200);
      const d = cellToWorld(layout, v, c, 200, 210);
      return { right: [r[0] - o[0], r[1] - o[1], r[2] - o[2]], down: [d[0] - o[0], d[1] - o[1], d[2] - o[2]] };
    };
    expect(at("axial").right[0]).toBeGreaterThan(0);
    expect(at("axial").down[1]).toBeGreaterThan(0);
    expect(at("coronal").right[0]).toBeGreaterThan(0);
    expect(at("coronal").down[2]).toBeLessThan(0);
    expect(at("sagittal").right[1]).toBeGreaterThan(0);
    expect(at("sagittal").down[2]).toBeLessThan(0);
  });

  it("ズームは、カーソルの下の点を動かさない。拡大率は上下限で止まる", () => {
    const layout = computePanelLayout(straight, "axial");
    const fit = fitView(layout, 640, 480);
    const c: Vec3 = [0, 0, 50];
    const before = cellToWorld(layout, fit, c, 123, 321);
    const z = zoomAt(fit, 123, 321, 3, fit.scale);
    expect(z.scale).toBeCloseTo(fit.scale * 3, 9);
    expect(dist(cellToWorld(layout, z, c, 123, 321), before)).toBeLessThan(1e-9);
    expect(zoomAt(fit, 0, 0, 1e6, fit.scale).scale).toBeCloseTo(fit.scale * 40, 9);
    expect(zoomAt(fit, 0, 0, 1e-6, fit.scale).scale).toBeCloseTo(fit.scale * 0.2, 9);
  });

  it("スライス送りは、面の法線に最も近いボクセル軸の間隔で進み、ボリュームの端で止まる", () => {
    expect(sliceStepMm(straight, [0, 0, 1])).toBe(2.5);
    expect(sliceStepMm(straight, [0, 1, 0])).toBe(0.8);
    expect(sliceStepMm(oblique, [0, 0, 1])).toBe(2.5);
    const layout = computePanelLayout(straight, "axial");
    const c: Vec3 = [0, 0, 50];
    expect(stepCenter(straight, layout, c, 2)).toEqual([0, 0, 55]);
    expect(stepCenter(straight, layout, c, -1)).toEqual([0, 0, 47.5]);
    const [lo, hi] = extentAlong(straight, [0, 0, 1]);
    expect([lo, hi]).toEqual([10, 10 + 39 * 2.5]);
    expect(stepCenter(straight, layout, c, 1000)[2]).toBe(hi);
    expect(stepCenter(straight, layout, c, -1000)[2]).toBe(lo);
    // 面内の成分は変わらない
    const cor = computePanelLayout(straight, "coronal");
    const s = stepCenter(straight, cor, [0, -0.4, 50], 3);
    expect([s[0], s[2]]).toEqual([0, 50]);
    expect(s[1]).toBeCloseTo(2.0, 9);
    // スライスの格子の間にいるとき（内視鏡への追従の後など）は、送る向きの隣のスライスへ進んで、格子へ戻る
    expect(stepCenter(straight, layout, [0, 0, 51], 1)[2]).toBeCloseTo(52.5, 9);
    expect(stepCenter(straight, layout, [0, 0, 51], -1)[2]).toBeCloseTo(50, 9);
    expect(stepCenter(straight, layout, [0, 0, 51.4], 2)[2]).toBeCloseTo(55, 9);
    expect(stepCenter(straight, layout, [0, 0, 52.5], 0)[2]).toBeCloseTo(52.5, 9);
  });

  it("何枚目か: 端で 1 と総数になる", () => {
    const layout = computePanelLayout(straight, "axial");
    expect(sliceIndex(straight, layout, [0, 0, 10])).toEqual({ index: 1, count: 40 });
    expect(sliceIndex(straight, layout, [0, 0, 10 + 39 * 2.5])).toEqual({ index: 40, count: 40 });
    expect(sliceIndex(straight, layout, [0, 0, 10 + 7 * 2.5])).toEqual({ index: 8, count: 40 });
  });

  it("スライスの格子に乗せる: 3 軸とも、いちばん近いスライスの位置になる（乗っている点は変えない）", () => {
    // straight: x は -40 から 0.8 ごと、y は -30 から 0.8 ごと、z は 10 から 2.5 ごと
    const s = snapToSlices(straight, [0.3, -0.5, 51]);
    expect(s[0]).toBeCloseTo(0, 9);
    expect(s[1]).toBeCloseTo(-0.4, 9);
    expect(s[2]).toBeCloseTo(50, 9);
    snapToSlices(straight, [0.8, -30, 52.5]).forEach((x, i) => expect(x).toBeCloseTo([0.8, -30, 52.5][i], 9));
    expect(snapToSlices(straight, [999, 999, 999])[2]).toBe(10 + 39 * 2.5);
    // 乗せた後は、1 枚送ると必ず 1 枚ぶん進む
    const layout = computePanelLayout(straight, "axial");
    expect(stepCenter(straight, layout, s, 1)[2] - s[2]).toBeCloseTo(2.5, 9);
  });

  it("点をボリュームの箱に収める（中の点は変えない）", () => {
    expect(clampToVolume(straight, [0, 0, 50])).toEqual([0, 0, 50]);
    const p = clampToVolume(straight, [1000, -1000, 0]);
    expect(p[0]).toBeCloseTo(-40 + 99 * 0.8, 9);
    expect(p[1]).toBe(-30);
    expect(p[2]).toBe(10);
  });
});
