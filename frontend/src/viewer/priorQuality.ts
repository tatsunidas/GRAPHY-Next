/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 剛体位置合わせの結果を「成功」とみなすかの判定（純関数）。
 *
 * 位置合わせの処理は、合わなくても数値を返す。合っていない 2 検査を同期すると、違う場所が同じ場所のように
 * 並ぶので、次のどれかなら失敗にする。
 * - limit: 平行移動か回転が探索範囲の端に張り付いた（答えが範囲の外にある）。
 * - overlap: 体どうしの重なりが、小さい方の体の半分に届かない。
 * - similarity: 重なった所の画素値の相関 r が √½ 未満（一方の画素値の変化の半分も、もう一方で説明できない）。
 *
 * 通っても合っていることの保証ではない（似た形が並ぶ所では、ずれた位置でも相関が高くなりうる）。
 */
import { applyMat4, bodyMaskIndices, sampleWorld, type RegVolume } from "./regGeometry";
import type { Vec3 } from "./regTransform";

export const MIN_OVERLAP = 0.5;
export const MIN_CORRELATION = Math.SQRT1_2;
/** 相関を測る点の数の目安。 */
const SAMPLES = 20_000;

export type AlignFailure = "limit" | "overlap" | "similarity";

export interface AlignQuality {
  readonly failure: AlignFailure | null;
  readonly overlap: number;
  readonly correlation: number;
}

export interface RigidOutcome {
  readonly matrix: readonly number[];
  readonly translationMm: readonly number[];
  readonly eulerDeg: readonly number[];
}

/** 体の点の索引と体積（mm³）。 */
export function bodyOf(vol: RegVolume): { indices: Int32Array; volumeMm3: number } {
  const indices = bodyMaskIndices(vol);
  const m = vol.indexToWorld;
  const det =
    m[0] * (m[5] * m[10] - m[6] * m[9]) - m[1] * (m[4] * m[10] - m[6] * m[8]) + m[2] * (m[4] * m[9] - m[5] * m[8]);
  return { indices, volumeMm3: indices.length * Math.abs(det) };
}

export function judgeAlignment(
  fixed: RegVolume,
  moving: RegVolume,
  outcome: RigidOutcome,
  limits: { translationMm: number; rotationDeg: number },
): AlignQuality {
  const atLimit =
    outcome.translationMm.some((v) => Math.abs(v) >= limits.translationMm - 1e-6) ||
    outcome.eulerDeg.some((v) => Math.abs(v) >= limits.rotationDeg - 1e-6);

  const f = bodyOf(fixed);
  const movingVolume = bodyOf(moving).volumeMm3;
  const mat = Float64Array.from(outcome.matrix);
  const [nx, ny] = fixed.dims;
  const step = Math.max(1, Math.floor(f.indices.length / SAMPLES));
  const p: Vec3 = [0, 0, 0];
  const q: Vec3 = [0, 0, 0];
  let total = 0;
  let n = 0;
  let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
  for (let s = 0; s < f.indices.length; s += step) {
    const flat = f.indices[s];
    const k = Math.floor(flat / (nx * ny));
    const rem = flat - k * nx * ny;
    const j = Math.floor(rem / nx);
    applyMat4(fixed.indexToWorld, rem - j * nx, j, k, p);
    applyMat4(mat, p[0], p[1], p[2], q);
    total++;
    const b = sampleWorld(moving, q[0], q[1], q[2]);
    if (!Number.isFinite(b)) continue;
    const a = fixed.data[flat];
    n++;
    sa += a; sb += b; saa += a * a; sbb += b * b; sab += a * b;
  }
  const smaller = Math.min(f.volumeMm3, movingVolume);
  const overlap = total > 0 && smaller > 0 ? Math.min(1, ((n / total) * f.volumeMm3) / smaller) : 0;
  const va = n > 1 ? saa - (sa * sa) / n : 0;
  const vb = n > 1 ? sbb - (sb * sb) / n : 0;
  const correlation = va > 0 && vb > 0 ? (sab - (sa * sb) / n) / Math.sqrt(va * vb) : 0;

  const failure: AlignFailure | null = atLimit
    ? "limit"
    : overlap < MIN_OVERLAP
      ? "overlap"
      : correlation < MIN_CORRELATION
        ? "similarity"
        : null;
  return { failure, overlap, correlation };
}
