/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * ボリューム本体の投げ縄切り取りの状態。純粋なロジックで、画素の配列は呼ぶ側が持つ。
 *
 * <p>切った所はビット列、操作ごとの差分は「行内の連続区間」[開始 index, 長さ, …] で持つ。
 * 画素の値は持たない（戻すときは呼ぶ側が元の値を与える）。
 */
import type { CutMode, ScreenMap } from "./volumeCut";

/** [start0, len0, start1, len1, …]（z-major の index）。1 区間は 1 行を超えない。 */
export type Runs = Int32Array;

type Dims = readonly [number, number, number];
interface Writable {
  length: number;
  [index: number]: number;
}

export class VolumeSculpt {
  readonly dims: Dims;
  private bits: Uint8Array;
  private count = 0;

  constructor(dims: Dims) {
    this.dims = dims;
    this.bits = new Uint8Array(Math.ceil((dims[0] * dims[1] * dims[2]) / 8));
  }

  get removedCount(): number {
    return this.count;
  }

  isRemoved(index: number): boolean {
    return (this.bits[index >> 3] & (1 << (index & 7))) !== 0;
  }

  /**
   * 新しく切る区間を求める（状態は変えない）。k を `slicesPerStep` 枚進めるごとに進み具合（0〜1）を返し、
   * 呼ぶ側が画面へ制御を戻せるようにする。画面へ写せないボクセル（w≈0）は投げ縄の外とする。
   */
  *plan(map: ScreenMap, inLasso: (x: number, y: number) => boolean, mode: CutMode, slicesPerStep = 8): Generator<number, Runs> {
    const [nx, ny, nz] = this.dims;
    const { x, y, w } = map;
    const wantInside = mode === "inside";
    const runs: number[] = [];
    let index = 0;
    for (let k = 0; k < nz; k++) {
      for (let j = 0; j < ny; j++) {
        let hx = x[1] * j + x[2] * k + x[3];
        let hy = y[1] * j + y[2] * k + y[3];
        let hw = w[1] * j + w[2] * k + w[3];
        let start = -1;
        for (let i = 0; i < nx; i++, index++, hx += x[0], hy += y[0], hw += w[0]) {
          const inside = Math.abs(hw) > 1e-9 && inLasso(hx / hw, hy / hw);
          if (inside === wantInside && !this.isRemoved(index)) {
            if (start < 0) start = index;
          } else if (start >= 0) {
            runs.push(start, index - start);
            start = -1;
          }
        }
        if (start >= 0) runs.push(start, index - start);
      }
      if ((k + 1) % slicesPerStep === 0 && k + 1 < nz) yield (k + 1) / nz;
    }
    return Int32Array.from(runs);
  }

  /**
   * マスク（表示格子と同じ並び・0 以外が内側）の内側または外側で、まだ切っていない区間を求める（状態は変えない）。
   * 進み具合の返し方は `plan` と同じ。
   */
  *planMask(mask: ArrayLike<number>, mode: CutMode, slicesPerStep = 8): Generator<number, Runs> {
    const [nx, ny, nz] = this.dims;
    const wantInside = mode === "inside";
    const runs: number[] = [];
    let index = 0;
    for (let k = 0; k < nz; k++) {
      for (let j = 0; j < ny; j++) {
        let start = -1;
        for (let i = 0; i < nx; i++, index++) {
          if ((mask[index] !== 0) === wantInside && !this.isRemoved(index)) {
            if (start < 0) start = index;
          } else if (start >= 0) {
            runs.push(start, index - start);
            start = -1;
          }
        }
        if (start >= 0) runs.push(start, index - start);
      }
      if ((k + 1) % slicesPerStep === 0 && k + 1 < nz) yield (k + 1) / nz;
    }
    return Int32Array.from(runs);
  }

  /** `runs` のうち、まだ切っていない部分（状態は変えない）。 */
  pending(runs: Runs): Runs {
    return filterRuns(runs, (i) => !this.isRemoved(i));
  }

  /** 区間を切った状態にする／戻した状態にする。 */
  mark(runs: Runs, removed: boolean): void {
    for (let r = 0; r < runs.length; r += 2) {
      const end = runs[r] + runs[r + 1];
      for (let i = runs[r]; i < end; i++) {
        if (this.isRemoved(i) === removed) continue;
        this.bits[i >> 3] ^= 1 << (i & 7);
        this.count += removed ? 1 : -1;
      }
    }
  }

  /** 切った所すべての区間（全復帰・埋め値の書き直し・画素の取り直しの後のかけ直し）。 */
  removedRuns(): Runs {
    const [nx, ny, nz] = this.dims;
    const runs: number[] = [];
    for (let row = 0; row < ny * nz; row++) {
      let start = -1;
      for (let i = row * nx; i < (row + 1) * nx; i++) {
        if (this.isRemoved(i)) {
          if (start < 0) start = i;
        } else if (start >= 0) {
          runs.push(start, i - start);
          start = -1;
        }
      }
      if (start >= 0) runs.push(start, (row + 1) * nx - start);
    }
    return Int32Array.from(runs);
  }
}

/** `runs` のうち `keep` が真の添字だけの区間（1 区間は 1 行を超えない性質を保つ）。 */
export function filterRuns(runs: Runs, keep: (index: number) => boolean): Runs {
  const out: number[] = [];
  for (let r = 0; r < runs.length; r += 2) {
    const end = runs[r] + runs[r + 1];
    let start = -1;
    for (let i = runs[r]; i < end; i++) {
      if (keep(i)) {
        if (start < 0) start = i;
      } else if (start >= 0) {
        out.push(start, i - start);
        start = -1;
      }
    }
    if (start >= 0) out.push(start, end - start);
  }
  return Int32Array.from(out);
}

export function runsVoxels(runs: Runs): number {
  let n = 0;
  for (let r = 1; r < runs.length; r += 2) n += runs[r];
  return n;
}

export function fillRuns(runs: Runs, data: Writable, value: number): void {
  for (let r = 0; r < runs.length; r += 2) {
    const end = runs[r] + runs[r + 1];
    for (let i = runs[r]; i < end; i++) data[i] = value;
  }
}

export function restoreRuns(runs: Runs, data: Writable, original: (index: number) => number): void {
  for (let r = 0; r < runs.length; r += 2) {
    const end = runs[r] + runs[r + 1];
    for (let i = runs[r]; i < end; i++) data[i] = original(i);
  }
}

/** 区間の外接箱 [i0,i1,j0,j1,k0,k1]（テクスチャの部分更新用）。空なら null。 */
export function runsExtent(runs: Runs, dims: Dims): [number, number, number, number, number, number] | null {
  if (runs.length === 0) return null;
  const [nx, ny] = dims;
  const e: [number, number, number, number, number, number] = [Infinity, -Infinity, Infinity, -Infinity, Infinity, -Infinity];
  for (let r = 0; r < runs.length; r += 2) {
    const i = runs[r] % nx;
    const row = (runs[r] - i) / nx;
    const j = row % ny;
    const k = (row - j) / ny;
    e[0] = Math.min(e[0], i);
    e[1] = Math.max(e[1], i + runs[r + 1] - 1);
    e[2] = Math.min(e[2], j);
    e[3] = Math.max(e[3], j);
    e[4] = Math.min(e[4], k);
    e[5] = Math.max(e[5], k);
  }
  return e;
}
