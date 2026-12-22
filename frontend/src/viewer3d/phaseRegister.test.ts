/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 時相の位置合わせ（既知のずれを入れて、取り戻して先頭の時相の格子へ載るか／無関係な像では採らないか）。
// 最適化そのものは Worker の代わりに registerRigid を直接呼ぶ（速さのため粗い 2 段）。
import { describe, expect, it } from "vitest";
import { makeVolume, sampleWorld, type RegVolume } from "../viewer/regGeometry";
import { registerRigid } from "../viewer/regCore";
import { nccUnder, regVolumeFromGeom, registerPhase, type RunRigid } from "./phaseRegister";

const N = 32;
const SP = 2;
const IOP = [1, 0, 0, 0, 1, 0];

/** 異方な楕円体＋非対称な結節の合成体積（regCore.test と同じ考え方。shift はデータを動かす量 mm）。 */
function phantom(shift: [number, number, number] = [0, 0, 0], origin: [number, number, number] = [0, 0, 0], seedOffset = 0): RegVolume {
  const data = new Float32Array(N * N * N);
  const half = ((N - 1) / 2) * SP;
  let o = 0;
  for (let k = 0; k < N; k++) for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const x = origin[0] + i * SP - half - shift[0];
    const y = origin[1] + j * SP - half - shift[1];
    const z = origin[2] + k * SP - half - shift[2];
    const e = (x / 30) ** 2 + (y / 20) ** 2 + (z / 24) ** 2;
    let v = 0;
    if (e < 1) v = 100;
    if (e > 0.72 && e < 1) v = 400;
    if (Math.hypot(x - 12 + seedOffset, y - 5, z + 8) < 6) v = 250;
    if (Math.hypot(x + 10, y + 11 - seedOffset, z - 9) < 5) v = 500;
    data[o++] = v;
  }
  return makeVolume(data, [N, N, N], IOP, origin, SP, SP, [0, 0, SP]);
}

const run: RunRigid = async (fixed, moving) => {
  const r = registerRigid(fixed, moving, {
    metric: "ncc", sameModality: true, sameFrameOfReference: true,
    pyramidMm: [8, 4, 2], samplesPerIteration: 1500, maxIterationsPerLevel: 60,
  });
  return { matrix: r.transform.matrix, translationMm: r.parameters.translationMm, eulerDeg: r.parameters.eulerDeg, aborted: r.aborted };
};
let calls = 0;
const counting: RunRigid = (f, m, p) => { calls++; return run(f, m, p); };

describe("registerPhase", () => {
  it("3 mm ずれた時相を、先頭の時相の格子へ戻す（NCC が上がり、画素が元の内容に近づく）", async () => {
    const fixed = phantom();
    const moving = phantom([3, -2, 2]); // 内容が (3,-2,2) mm ずれた時相（格子は同じ位置情報）
    const r = await registerPhase(fixed, moving, { run: counting });
    expect(r.applied).toBe(true);
    expect(r.after!).toBeGreaterThan(r.before! + 0.01);
    // 回復した移動量（moving の内容を fixed へ戻す量）が真値（3,-2,2）に 0.5 mm 以内
    expect(Math.abs(r.translationMm[0] - 3)).toBeLessThan(0.5);
    expect(Math.abs(r.translationMm[1] + 2)).toBeLessThan(0.5);
    expect(Math.abs(r.translationMm[2] - 2)).toBeLessThan(0.5);
    // 再サンプルした画素と fixed の平均絶対差が、位置の情報どおりより小さい
    const mad = (a: ArrayLike<number>, b: ArrayLike<number>) => { let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]); return s / a.length; };
    const plain = await registerPhase(fixed, moving, { run: async () => ({ matrix: new Float64Array(16), translationMm: [0, 0, 0], eulerDeg: [0, 0, 0], aborted: true }) });
    expect(plain.applied).toBe(false);
    expect(mad(r.values, fixed.data)).toBeLessThan(mad(plain.values, fixed.data) * 0.5);
  });

  it("視野（原点）がずれた時相も、先頭の格子へ載る（格子の位置情報の差は再サンプルで吸収）", async () => {
    const fixed = phantom();
    const moving = phantom([0, 0, 0], [4, 0, 0]); // 原点が 4 mm 違う（同じ内容が、その分だけ別の画素にある）
    const r = await registerPhase(fixed, moving, { run });
    expect(r.values.length).toBe(fixed.data.length);
    expect(r.values.every(Number.isFinite)).toBe(true); // 範囲外は NaN のまま残さない
  });

  it("負例: 無関係な像（内容が別物）では位置合わせを採らず、位置の情報どおり", async () => {
    const fixed = phantom();
    // 乱数的な別の内容
    const rnd = new Float32Array(N * N * N);
    let s = 12345;
    for (let i = 0; i < rnd.length; i++) { s = (s * 1664525 + 1013904223) >>> 0; rnd[i] = (s >>> 8) % 500; }
    const unrelated = makeVolume(rnd, [N, N, N], IOP, [0, 0, 0], SP, SP, [0, 0, SP]);
    const r = await registerPhase(fixed, unrelated, { run });
    expect(r.applied).toBe(false);
    expect(r.translationMm).toEqual([0, 0, 0]);
  });

  it("負例: 中止された実行は採らない", async () => {
    const fixed = phantom();
    const moving = phantom([3, 0, 0]);
    const r = await registerPhase(fixed, moving, { run: async () => ({ matrix: new Float64Array(16), translationMm: [9, 9, 9], eulerDeg: [0, 0, 0], aborted: true }) });
    expect(r.applied).toBe(false);
  });
});

describe("nccUnder", () => {
  it("同じ体積は NCC が 1、ずれると下がる。標本が少なければ null", () => {
    const a = phantom();
    expect(nccUnder(a, a, null)!.ncc).toBeGreaterThan(0.999);
    expect(nccUnder(a, phantom([6, 0, 0]), null)!.ncc).toBeLessThan(0.97);
    const far = makeVolume(new Float32Array(N * N * N), [N, N, N], IOP, [5000, 0, 0], SP, SP, [0, 0, SP]);
    expect(nccUnder(a, far, null)).toBeNull();
  });
});

describe("regVolumeFromGeom", () => {
  it("vtk の幾何から作った体積の格子点が、元の幾何の world と一致する", () => {
    const g = { dims: [4, 3, 2] as [number, number, number], spacing: [2, 3, 5] as [number, number, number], origin: [10, 20, 30] as [number, number, number], direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
    const v = regVolumeFromGeom(new Int16Array(24).map((_, i) => i), g);
    expect(Array.from(v.indexToWorld).slice(0, 12)).toEqual([2, 0, 0, 10, 0, 3, 0, 20, 0, 0, 5, 30]);
    expect(v.data[5]).toBe(5);
    expect(sampleWorld(v, 12, 23, 30)).toBe(v.data[1 + 1 * 4]);
  });
});
