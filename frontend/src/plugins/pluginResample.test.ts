/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * プラグイン host API のリサンプル（H21）。
 *
 * <p>ここが狂うと「位置合わせは合っているのに値が別の場所から来る」という、
 * **画面では気付けない**壊れ方をする。真値が閉じた式で書ける格子で固定する。
 */
import { describe, expect, it } from "vitest";
import { projectPluginPoints, resamplePluginVolume } from "./pluginResample";
import { dvfTransform, identityTransform, linearTransform, mat4Identity } from "../viewer/regTransform";
import type { PluginVolume, PluginVolumeGrid } from "./pluginTypes";

/** 軸平行・等方の格子（index → world は原点 ＋ 間隔）。 */
function grid(dims: [number, number, number], spacing: number, origin: [number, number, number]) {
  const m = [
    spacing, 0, 0, origin[0],
    0, spacing, 0, origin[1],
    0, 0, spacing, origin[2],
    0, 0, 0, 1,
  ];
  const inv = [
    1 / spacing, 0, 0, -origin[0] / spacing,
    0, 1 / spacing, 0, -origin[1] / spacing,
    0, 0, 1 / spacing, -origin[2] / spacing,
    0, 0, 0, 1,
  ];
  return {
    dims,
    spacing: [spacing, spacing, spacing] as [number, number, number],
    indexToWorld: m,
    worldToIndex: inv,
  } satisfies PluginVolumeGrid;
}

function volume(g: PluginVolumeGrid, fill: (i: number, j: number, k: number) => number): PluginVolume {
  const [nx, ny, nz] = g.dims;
  const data = new Float32Array(nx * ny * nz);
  let o = 0;
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) data[o++] = fill(i, j, k);
  return {
    ...g,
    data,
    ipp: [g.indexToWorld[3], g.indexToWorld[7], g.indexToWorld[11]],
    iop: [1, 0, 0, 0, 1, 0],
    sliceStep: [0, 0, g.spacing[2]],
    frameOfReferenceUid: "1.2.3",
    modality: "CT",
    unit: "HU",
    sliceThickness: g.spacing[2],
    seriesUid: "s",
    studyUid: "st",
  };
}

describe("プラグイン向けリサンプル（H21）", () => {
  const src = grid([4, 4, 4], 2, [0, 0, 0]);
  // 値 = world x 座標（どこから引いてきたかが値で分かる）。
  const source = volume(src, (i) => i * 2);

  it("★ 変換なしなら同じ格子で値が変わらない", () => {
    const out = resamplePluginVolume(source, null, src);
    expect(Array.from(out.data.slice(0, 4))).toEqual([0, 2, 4, 6]);
    expect(out.dims).toEqual([4, 4, 4]);
  });

  it("★ 別格子（細かい格子）へ引き直せる（値は world 座標に従う）", () => {
    const fine = grid([7, 1, 1], 1, [0, 0, 0]);
    const out = resamplePluginVolume(source, null, fine);
    // world x = 0,1,2,...,6 → 値も同じ（線形補間）。
    expect(Array.from(out.data)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it("★ 平行移動の変換が値の引き先を動かす（向きは target→source の pull-back）", () => {
    const m = mat4Identity();
    m[3] = 2; // x に +2mm
    const t = linearTransform(m, { dof: 6, center: [0, 0, 0] });
    const out = resamplePluginVolume(source, t, src);
    // target の x=0 は source の x=2 を引く。
    expect(out.data[0]).toBeCloseTo(2, 6);
    expect(out.data[1]).toBeCloseTo(4, 6);
  });

  it("★ 範囲外は NaN（0 で埋めない＝「視野の外」と「空気」を混同しない）", () => {
    const outside = grid([2, 1, 1], 1, [100, 0, 0]);
    const out = resamplePluginVolume(source, null, outside);
    expect(Number.isNaN(out.data[0])).toBe(true);
  });

  it("出力は目標格子の幾何を持つ（元の幾何を引きずらない）", () => {
    const target = grid([2, 2, 2], 5, [10, 20, 30]);
    const out = resamplePluginVolume(source, null, target);
    expect(out.spacing).toEqual([5, 5, 5]);
    expect(out.ipp).toEqual([10, 20, 30]);
    expect(out.indexToWorld).toEqual(target.indexToWorld);
    // 由来のメタ（単位・モダリティ）は保つ。
    expect(out.unit).toBe("HU");
    expect(out.modality).toBe("CT");
  });
});

describe("プラグイン向けの点の投影（H82）", () => {
  const rot = (deg: number) => {
    const c = Math.cos((deg * Math.PI) / 180), s = Math.sin((deg * Math.PI) / 180);
    const m = mat4Identity();
    m[0] = c; m[1] = -s; m[4] = s; m[5] = c; // z まわり
    return m;
  };
  const near = (a: number[], b: number[], eps = 1e-6) => a.forEach((v, i) => expect(Math.abs(v - b[i])).toBeLessThan(eps));

  it("★ 恒等（null・恒等変換）では入力と一致", () => {
    const pts: [number, number, number][] = [[1, 2, 3], [-4.5, 0, 10]];
    expect(projectPluginPoints(null, pts).map((p) => p.lps)).toEqual(pts);
    expect(projectPluginPoints(identityTransform(), pts).map((p) => p.lps)).toEqual(pts);
  });

  it("★ 平行移動＋回転（剛体）が解析解と 1e-6 mm 以内で一致", () => {
    const m = rot(30);
    m[3] = 5; m[7] = -2; m[11] = 1.5;
    const t = linearTransform(m, { dof: 6 });
    const [x, y, z] = [10, 20, 30];
    const c = Math.cos(Math.PI / 6), s = Math.sin(Math.PI / 6);
    const expected = [c * x - s * y + 5, s * x + c * y - 2, z + 1.5];
    near(projectPluginPoints(t, [[x, y, z]])[0].lps, expected);
  });

  it("★ 向き: fixed→moving。resample と同じ向きで、逆（moving→fixed）の点は一致しない（負例）", () => {
    const m = mat4Identity();
    m[3] = 7; // fixed の点 p は moving の p+7 へ
    const t = linearTransform(m, { dof: 6 });
    expect(projectPluginPoints(t, [[1, 0, 0]])[0].lps[0]).toBeCloseTo(8, 9);
    // 逆向きに読む（moving の点 8 を fixed の 1 とみなす）と 15 になって一致しない
    expect(projectPluginPoints(t, [[8, 0, 0]])[0].lps[0]).not.toBeCloseTo(1, 3);
    // resample と同じ向きの証拠: target(fixed) の x=0 は source(moving) の x=7 を引く
    const src = grid([8, 1, 1], 1, [0, 0, 0]);
    const out = resamplePluginVolume(volume(src, (i) => i), t, grid([1, 1, 1], 1, [0, 0, 0]));
    expect(out.data[0]).toBeCloseTo(7, 6);
  });

  it("★ 変位場（dvf）は制御点で、その点の変位だけ動く", () => {
    const dims: [number, number, number] = [2, 2, 2];
    const d = new Float32Array(2 * 2 * 2 * 3);
    // 制御点 (1,0,0)（index 1）の変位だけ (3, -1, 0.5)
    d[1 * 3 + 0] = 3; d[1 * 3 + 1] = -1; d[1 * 3 + 2] = 0.5;
    const t = dvfTransform(d, dims, [0, 0, 0], [10, 10, 10]);
    near(projectPluginPoints(t, [[10, 0, 0]])[0].lps, [13, -1, 0.5]);
    near(projectPluginPoints(t, [[0, 0, 0]])[0].lps, [0, 0, 0]); // 変位ゼロの制御点は動かない
  });

  it("★ outOfFov: target を渡すと格子の外を示す。座標は丸めない。target なしは判定しない（省略）", () => {
    const g = grid([4, 4, 4], 2, [0, 0, 0]); // x は -1..7 mm がボクセルの外縁
    const r = projectPluginPoints(null, [[0, 0, 0], [7, 0, 0], [7.1, 0, 0], [-1.1, 0, 0], [100, 0, 0]], g);
    expect(r.map((p) => p.outOfFov)).toEqual([false, false, true, true, true]);
    expect(r[4].lps).toEqual([100, 0, 0]); // 端へ丸めない
    expect(projectPluginPoints(null, [[100, 0, 0]])[0].outOfFov).toBeUndefined();
  });

  it("NaN は 0 にしない（変換が NaN を返したら outOfFov）", () => {
    const t = { kind: "linear", mapPoint: (_x: number, _y: number, _z: number, out: number[]) => { out[0] = NaN; out[1] = 1; out[2] = 2; } };
    const r = projectPluginPoints(t, [[0, 0, 0]], grid([2, 2, 2], 1, [0, 0, 0]))[0];
    expect(Number.isNaN(r.lps[0])).toBe(true);
    expect(r.outOfFov).toBe(true);
  });
});
