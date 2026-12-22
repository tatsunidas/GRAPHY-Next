/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 3D ビューアの「平滑化」（表示だけ）の純ロジック。
 *
 * <p>平滑化は描画の入力にだけ使う別の配列に対して行い、元の画素は書き換えない。
 * 計算は `regGeometry.gaussianSmoothSteps`（位置合わせと同じガウス）を、UI を止めないよう時間で区切って回す。
 * σ は mm で指定し、軸ごとの voxel 数へ直す（異方性ボクセルでも物理的に等方になる）。
 */
import { gaussianSmoothSteps } from "./regGeometry";

/** 選べる σ（mm）。0 は平滑化なし。上限 3 mm は見た目の目安で、臨床上の根拠はない。 */
export const SMOOTHING_STEPS_MM: readonly number[] = [0, 0.5, 1, 1.5, 2, 2.5, 3];
export const SMOOTHING_MAX_MM = 3;

/** 受け付ける σ か（0 以上・上限以下の有限値）。刻みは UI の都合で、API は連続値も受ける。 */
export function isValidSigmaMm(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= SMOOTHING_MAX_MM;
}

/** mm の σ を軸ごとの voxel 数へ。間隔が 0 以下の軸は平滑化しない（0）。 */
export function sigmaVoxFromMm(sigmaMm: number, spacing: readonly [number, number, number]): [number, number, number] {
  const f = (s: number) => (s > 0 && sigmaMm > 0 ? sigmaMm / s : 0);
  return [f(spacing[0]), f(spacing[1]), f(spacing[2])];
}

interface TypedCtor {
  new (n: number): ArrayLike<number> & { [i: number]: number };
}

/** 整数型の範囲（丸めのとき型の外へ出さない）。浮動小数型は null。 */
function intRange(c: unknown): [number, number] | null {
  if (c === Int8Array) return [-128, 127];
  if (c === Uint8Array || c === Uint8ClampedArray) return [0, 255];
  if (c === Int16Array) return [-32768, 32767];
  if (c === Uint16Array) return [0, 65535];
  if (c === Int32Array) return [-2147483648, 2147483647];
  if (c === Uint32Array) return [0, 4294967295];
  return null;
}

/**
 * 平滑化の結果（Float32）を、元と同じ型へ戻す。整数型は四捨五入して型の範囲に収める。
 * 元が Float32/Float64 のときは Float32 の結果をそのまま使う（コピーしない）。
 */
export function castLike(source: ArrayLike<number>, result: Float32Array): ArrayLike<number> {
  const ctor = (source as { constructor: unknown }).constructor;
  const range = intRange(ctor);
  if (!range) return result;
  const out = new (ctor as TypedCtor)(result.length);
  const [lo, hi] = range;
  for (let i = 0; i < result.length; i++) {
    const v = Math.round(result[i]);
    out[i] = v < lo ? lo : v > hi ? hi : v;
  }
  return out;
}

/** 元の画素 1 つあたりのバイト数（型から。不明なら 4）。 */
export function bytesPerVoxelOf(source: ArrayLike<number>): number {
  const b = (source as { BYTES_PER_ELEMENT?: number }).BYTES_PER_ELEMENT;
  return typeof b === "number" && b > 0 ? b : 4;
}

/**
 * 平滑化に必要なメモリが、ボリュームのバジェットに収まるか。
 * 既存の消費は「キャッシュ側＋vtk 用のコピー」の 2 本、平滑化の追加は Float32 の作業配列 2 本（8 B/voxel）＋結果（元と同じ型）。
 */
export function smoothingFits(voxels: number, bytesPerVoxel: number, budgetMb: number): { fits: boolean; neededMb: number } {
  const needed = voxels * bytesPerVoxel * 2 + voxels * (8 + bytesPerVoxel);
  const neededMb = Math.ceil(needed / (1024 * 1024));
  return { fits: neededMb <= budgetMb, neededMb };
}

export interface RunSmoothingOptions {
  /** 進み具合（0〜1）。 */
  onProgress?: (p: number) => void;
  /** 世代が変わった（古い計算）なら true。true になったら計算を捨てて null を返す。 */
  isStale: () => boolean;
  /** 1 回に続けて計算する時間（ms）。既定 12。 */
  sliceMs?: number;
  /** 計算の合間に UI へ戻る方法（テストで差し替える）。 */
  yieldToUi?: () => Promise<void>;
}

const defaultYield = () => new Promise<void>((r) => setTimeout(r, 0));

/**
 * `source` を σ（mm）で平滑化した配列を、元と同じ型で返す。古くなったら null。
 * σ=0 は呼ばない（呼び出し側が元の配列へ戻す）。
 */
export async function runSmoothing(
  source: ArrayLike<number>,
  dims: readonly [number, number, number],
  spacing: readonly [number, number, number],
  sigmaMm: number,
  opts: RunSmoothingOptions,
): Promise<ArrayLike<number> | null> {
  const sigmaVox = sigmaVoxFromMm(sigmaMm, spacing);
  const sliceMs = opts.sliceMs ?? 12;
  const yieldToUi = opts.yieldToUi ?? defaultYield;
  const it = gaussianSmoothSteps(source, dims, sigmaVox);
  let t0 = performance.now();
  let step = it.next();
  while (!step.done) {
    if (performance.now() - t0 >= sliceMs) {
      // 進捗は UI へ戻るときだけ通知する（線の束ごとに通知すると、描画の更新が計算を上回る）
      opts.onProgress?.(step.value);
      await yieldToUi();
      if (opts.isStale()) return null;
      t0 = performance.now();
    }
    step = it.next();
  }
  if (opts.isStale()) return null;
  opts.onProgress?.(1);
  return castLike(source, step.value);
}
