/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 対応点（2 つの画像で同じ場所を指した点の組）から、剛体の位置合わせを求める。
 *
 * 向きは {@link WorldTransform} と同じ **fixed → moving**（患者 LPS mm）。
 * |R·fixed + t − moving|² の和を最小にする回転 R と平行移動 t を、相互共分散行列の特異値分解で解く
 * （拡大縮小・鏡像は含めない）。
 */
import { jacobiEigenvectors } from "./jacobiEigen";
import { mat4Identity, type Vec3 } from "./regTransform";

export interface LandmarkPair {
  fixed: Vec3;
  moving: Vec3;
}

export interface LandmarkFit {
  /** 4×4（row-major）。fixed world → moving world。 */
  matrix: Float64Array;
  /** 点ごとのずれ（mm。入力と同じ順）。 */
  residualsMm: number[];
  /** ずれの 2 乗平均の平方根（mm）。 */
  rmsMm: number;
}

export type LandmarkResult =
  | { ok: true; fit: LandmarkFit }
  /** `tooFew`: 3 組に足りない。`collinear`: 点がほぼ一直線で、その線のまわりの回転が決まらない。 */
  | { ok: false; reason: "tooFew" | "collinear" };

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const unit = (a: Vec3): Vec3 => scale(a, 1 / Math.hypot(a[0], a[1], a[2]));
const apply = (m: number[][], v: Vec3): Vec3 => [dot(m[0] as Vec3, v), dot(m[1] as Vec3, v), dot(m[2] as Vec3, v)];
const transpose = (m: number[][]) => [0, 1, 2].map((i) => [m[0][i], m[1][i], m[2][i]]);
const centroid = (p: Vec3[]): Vec3 => scale(p.reduce<Vec3>((a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]], [0, 0, 0]), 1 / p.length);

/** 重心まわりの点を、広がりの大きい軸の順に分解する（3 本の軸）。 */
function principalAxes(m: number[][]): Vec3[] {
  return jacobiEigenvectors(m)
    .map((v) => ({ v, value: dot(v, apply(m, v)) }))
    .sort((a, b) => b.value - a.value)
    .map((e) => e.v);
}

/** 主軸の直線からの距離の 2 乗平均平方根（mm）。 */
export function offLineSpreadMm(points: Vec3[]): number {
  const c = centroid(points);
  const d = points.map((p) => sub(p, c));
  const cov = [0, 1, 2].map((i) => [0, 1, 2].map((j) => d.reduce((a, v) => a + v[i] * v[j], 0)));
  const axis = principalAxes(cov)[0];
  return Math.sqrt(d.reduce((a, v) => a + Math.max(0, dot(v, v) - dot(v, axis) ** 2), 0) / points.length);
}

/**
 * @param minOffLineMm 主軸の直線からの広がりがこれ未満なら一直線とみなして断る。点を指す誤差
 *   （画像のボクセルの対角長）を呼び出し側が渡す——それより細い広がりは、誤差と区別できない。
 */
export function fitLandmarks(pairs: readonly LandmarkPair[], minOffLineMm: number): LandmarkResult {
  if (pairs.length < 3) return { ok: false, reason: "tooFew" };
  const fixed = pairs.map((p) => p.fixed), moving = pairs.map((p) => p.moving);
  const limit = Math.max(minOffLineMm, 1e-6);
  if (offLineSpreadMm(fixed) < limit || offLineSpreadMm(moving) < limit) return { ok: false, reason: "collinear" };

  const cf = centroid(fixed), cm = centroid(moving);
  const f = fixed.map((p) => sub(p, cf)), m = moving.map((p) => sub(p, cm));
  // H = Σ f·mᵀ。H·Hᵀ の固有ベクトルが fixed 側の軸 u、Hᵀ·u が対応する moving 側の軸 v。
  const h = [0, 1, 2].map((i) => [0, 1, 2].map((j) => f.reduce((a, v, k) => a + v[i] * m[k][j], 0)));
  const ht = transpose(h);
  const hht = [0, 1, 2].map((i) => [0, 1, 2].map((j) => dot(h[i] as Vec3, h[j] as Vec3)));
  const [u1, u2] = principalAxes(hht);
  const v1 = unit(apply(ht, u1));
  const w = apply(ht, u2);
  const w2 = sub(w, scale(v1, dot(w, v1)));
  if (!(Math.hypot(...w2) > 0)) return { ok: false, reason: "collinear" };
  const v2 = unit(w2);
  // 3 本目は外積で作る。鏡像にならず、広がりの最も小さい軸の向きも最適になる。
  const u = [u1, u2, cross(u1, u2)], v = [v1, v2, cross(v1, v2)];
  const r = [0, 1, 2].map((i) => [0, 1, 2].map((j) => v[0][i] * u[0][j] + v[1][i] * u[1][j] + v[2][i] * u[2][j]));
  const t = sub(cm, apply(r, cf));

  const matrix = mat4Identity();
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) matrix[i * 4 + j] = r[i][j];
    matrix[i * 4 + 3] = t[i];
  }
  const residualsMm = pairs.map((p) => {
    const q = apply(r, p.fixed);
    return Math.hypot(q[0] + t[0] - p.moving[0], q[1] + t[1] - p.moving[1], q[2] + t[2] - p.moving[2]);
  });
  const rmsMm = Math.sqrt(residualsMm.reduce((a, e) => a + e * e, 0) / residualsMm.length);
  return { ok: true, fit: { matrix, residualsMm, rmsMm } };
}
