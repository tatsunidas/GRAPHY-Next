/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 時相の位置合わせ（位置の情報が先頭の時相の格子と違う時相だけ）。純関数と、Worker 呼び出しの薄い層。
 *
 * 時相の切替は、先頭の時相と同じ格子の画素だけを入れ替える（補間はしない）。造影の各相などで撮影位置・視野が
 * わずかに違うシリーズは、ここで先頭の時相の格子へ再サンプルしてから渡す。再サンプルは位置の情報（患者座標 LPS mm）
 * どおり。そのうえで剛体位置合わせ（NCC・同じ Frame of Reference の探索範囲）を掛け、重なり部分の NCC が
 * 雑音を超えて改善したときだけ採る。採らないときは位置の情報どおりのまま。体動の補正はしない（位置の情報が
 * 揃っているときは、ここを通らない）。
 */
import { GRID_EDGE_TOLERANCE, resampleToGrid } from "../viewer/gridResample";
import type { VolumeGeom } from "../viewer/labelVolume";
import { makeVolume, sampleWorld, type RegVolume } from "../viewer/regGeometry";
import { ncc } from "../viewer/regMetrics";
import { linearTransform, type WorldTransform } from "../viewer/regTransform";
import { runRigidInWorker } from "../viewer/regWorkerClient";
import { accepted, buildAlignRequest } from "../viewer/stitchAutoAlign";

/** vtk の画像データの幾何と画素から、位置合わせ用のボリュームを作る（画素は Float32 へコピー）。 */
export function regVolumeFromGeom(values: ArrayLike<number>, g: VolumeGeom): RegVolume {
  const [sx, sy, sz] = g.spacing;
  const d = g.direction;
  const data = values instanceof Float32Array ? values.slice() : Float32Array.from(values as ArrayLike<number>);
  return makeVolume(
    data,
    g.dims,
    [d[0], d[3], d[6], d[1], d[4], d[7]],
    g.origin,
    sx,
    sy,
    [d[2] * sz, d[5] * sz, d[8] * sz],
  );
}

/** 重なりで標本にできる最少の点数（これ未満は「判定できない」）。 */
export const MIN_SAMPLES = 200;

/**
 * fixed の格子点を間引いて取り、moving を（変換して）引いた NCC。範囲外は捨てる。標本が少なければ null。
 * `transform` は fixed world → moving world（null は恒等＝位置の情報どおり）。
 */
export function nccUnder(
  fixed: RegVolume,
  moving: RegVolume,
  transform: WorldTransform | null,
  maxSamples = 30000,
): { ncc: number; count: number } | null {
  const [nx, ny, nz] = fixed.dims;
  const total = nx * ny * nz;
  const stride = Math.max(1, Math.floor(total / maxSamples));
  const m = fixed.indexToWorld;
  const f = new Float64Array(Math.ceil(total / stride));
  const g = new Float64Array(f.length);
  const p: [number, number, number] = [0, 0, 0];
  let c = 0;
  for (let idx = 0; idx < total; idx += stride) {
    const k = Math.floor(idx / (nx * ny));
    const r = idx - k * nx * ny;
    const j = Math.floor(r / nx);
    const i = r - j * nx;
    let x = m[0] * i + m[1] * j + m[2] * k + m[3];
    let y = m[4] * i + m[5] * j + m[6] * k + m[7];
    let z = m[8] * i + m[9] * j + m[10] * k + m[11];
    if (transform) {
      transform.mapPoint(x, y, z, p);
      [x, y, z] = p;
    }
    const v = sampleWorld(moving, x, y, z);
    if (!Number.isFinite(v)) continue;
    f[c] = fixed.data[idx];
    g[c] = v;
    c++;
  }
  if (c < MIN_SAMPLES) return null;
  return { ncc: ncc({ fixed: f, moving: g, count: c, patchSize: 1 }), count: c };
}

/** 位置合わせの実行（Worker）。結果の行列は fixed world → moving world（row-major 16）。 */
export interface RigidRun {
  matrix: ArrayLike<number>;
  translationMm: readonly [number, number, number];
  eulerDeg: readonly [number, number, number];
  aborted: boolean;
}
export type RunRigid = (fixed: RegVolume, moving: RegVolume, onProgress?: (fraction: number) => void) => Promise<RigidRun>;

const runInWorker: RunRigid = async (fixed, moving, onProgress) => {
  const iopOf = (v: RegVolume) => {
    const m = v.indexToWorld;
    const [sx, sy] = v.spacing;
    return [m[0] / sx, m[4] / sx, m[8] / sx, m[1] / sy, m[5] / sy, m[9] / sy];
  };
  // Worker へは画素のバッファを転送する（呼び出し側の配列が空になる）ので、写しを渡す。
  const copy = (v: RegVolume): RegVolume => ({ ...v, data: v.data.slice() });
  const req = buildAlignRequest(
    { volume: copy(fixed), iop: iopOf(fixed), modality: "", patientId: "" },
    { volume: copy(moving), iop: iopOf(moving), modality: "", patientId: "" },
    { scope: "rigid", sameFrameOfReference: true },
  );
  const done = await runRigidInWorker(req, (p) => onProgress?.(p.fraction)).promise;
  return { matrix: done.matrix, translationMm: done.translationMm, eulerDeg: done.eulerDeg, aborted: done.aborted };
};

export interface PhaseRegistration {
  /** 先頭の時相の格子へ再サンプルした画素（範囲外は moving の最小値で埋める）。 */
  values: Float32Array;
  /** 剛体位置合わせを採ったか（false は位置の情報どおり）。 */
  applied: boolean;
  /** 重なり部分の NCC（位置の情報どおり／位置合わせ後）。標本が足りなければ null。 */
  before: number | null;
  after: number | null;
  translationMm: [number, number, number];
  eulerDeg: [number, number, number];
  /** 位置合わせの実行そのものが失敗したときの理由（そのときは位置の情報どおり）。 */
  error?: string;
}

/**
 * moving（位置の情報が先頭の時相と違う時相）を fixed（先頭の時相）の格子へ載せる。
 * 位置合わせが採られなければ、位置の情報どおりの再サンプル。
 */
export async function registerPhase(
  fixed: RegVolume,
  moving: RegVolume,
  opts: { run?: RunRigid; onProgress?: (fraction: number) => void } = {},
): Promise<PhaseRegistration> {
  const run = opts.run ?? runInWorker;
  const base = nccUnder(fixed, moving, null);
  let transform: WorldTransform | null = null;
  let after: { ncc: number; count: number } | null = null;
  let translationMm: [number, number, number] = [0, 0, 0];
  let eulerDeg: [number, number, number] = [0, 0, 0];
  let applied = false;
  let r: RigidRun | null = null;
  let error: string | undefined;
  try {
    r = await run(fixed, moving, opts.onProgress);
  } catch (e) {
    error = String(e); // 実行の失敗は黙って成功にせず、理由を残して位置の情報どおりにする
  }
  if (r && !r.aborted && r.matrix.length === 16) {
    const cand = linearTransform(Float64Array.from(r.matrix), { dof: 6 });
    after = nccUnder(fixed, moving, cand);
    if (base && after && accepted(base.ncc, after.ncc, after.count)) {
      transform = cand;
      applied = true;
      translationMm = [r.translationMm[0], r.translationMm[1], r.translationMm[2]];
      eulerDeg = [r.eulerDeg[0], r.eulerDeg[1], r.eulerDeg[2]];
    }
  }
  const out = resampleToGrid(moving, transform, fixed, GRID_EDGE_TOLERANCE);
  let lo = Infinity;
  for (let i = 0; i < moving.data.length; i++) if (moving.data[i] < lo) lo = moving.data[i];
  if (!Number.isFinite(lo)) lo = 0;
  for (let i = 0; i < out.length; i++) if (Number.isNaN(out[i])) out[i] = lo;
  return { values: out, applied, before: base?.ncc ?? null, after: after?.ncc ?? null, translationMm, eulerDeg, ...(error ? { error } : {}) };
}

