/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 複数の ROI（LabelVolume）を、表示のボリュームの格子に 1 枚のラベル番号（0＝どの ROI でもない、1〜255）へまとめる純関数群。
// DOM・WebGL に触らない。写し替えは患者座標（LPS mm）だけで行い、番号は補間しない（境目に実在しない番号を作らない）。

import { axisWeights } from "./cinematicBudget";
import { countForeground, voxelToWorld, worldToVoxel, type LabelVolume, type VolumeGeom } from "./labelVolume";

/** 1 バイトの番号で持てる ROI の数（0 は「どの ROI でもない」）。 */
export const MAX_LABELS = 255;

export interface LabelSource {
  id: string;
  lv: LabelVolume;
}

export type LabelComposite =
  | {
      ok: true;
      /** 表示の格子と同じ寸法。x が最速。 */
      data: Uint8Array;
      dims: [number, number, number];
      /** 番号 l の ROI は ids[l − 1]（渡した順）。 */
      ids: string[];
      /** 番号ごとの優先（大きいほど重なりで勝つ）。添字は番号（0 は使わない）。 */
      rank: number[];
    }
  | { ok: false; reason: "too-many"; count: number };

/** 2 つの格子が同じか（寸法が一致し、原点・間隔・向きの差が丸め誤差の範囲）。 */
export function sameGrid(a: VolumeGeom, b: VolumeGeom): boolean {
  for (let i = 0; i < 3; i++) {
    if (a.dims[i] !== b.dims[i]) return false;
    if (Math.abs(a.origin[i] - b.origin[i]) > 1e-4) return false;
    if (Math.abs(a.spacing[i] - b.spacing[i]) > 1e-6) return false;
  }
  for (let i = 0; i < 9; i++) if (Math.abs(a.direction[i] - b.direction[i]) > 1e-6) return false;
  return true;
}

/**
 * ROI を表示の格子 {@link grid} に写し、番号を振る。番号は渡した順（1 から）。
 * 重なった所は、前景のボクセル数の少ない ROI が勝つ（入れ子の内側の細部が残る。同数なら後の物）。
 * 格子が違う ROI は、表示の各ボクセル中心の患者座標から ROI の最近傍のボクセルを引く。
 */
/** 前景のボクセル数（ROI の中身 lv ごとに覚える。中身が変われば lv は別の物になる）。全ボクセルを走査するので、何度も数えない。 */
const foregroundCache = new WeakMap<LabelVolume, number>();
function foregroundCount(lv: LabelVolume): number {
  let n = foregroundCache.get(lv);
  if (n === undefined) {
    n = countForeground(lv);
    foregroundCache.set(lv, n);
  }
  return n;
}

export function composeLabels(grid: VolumeGeom, sources: LabelSource[]): LabelComposite {
  const p = prepareCompose(grid, sources, sources.map((s) => foregroundCount(s.lv)));
  if (!p.ok) return p.result;
  p.order.forEach((si, pos) => p.writeOne(si, pos));
  return p.result;
}

/**
 * `composeLabels` と同じ結果を、ROI を 1 件書くごとに `yieldToUi` で画面へ制御を返しながら作る
 * （件数が多いと 1 回の同期処理が数秒続いて、画面が固まるため）。`onProgress(done, total)` は 1 件書くたびに呼ぶ。
 * `isCancelled()` が真になったら、そこで打ち切って null を返す（新しい要求が来たとき）。
 */
export async function composeLabelsAsync(
  grid: VolumeGeom,
  sources: LabelSource[],
  hooks: {
    /** ROI の前景のボクセル数を数えている間（1 件ごと）。 */
    onScan?: (done: number, total: number) => void;
    onProgress?: (done: number, total: number) => void;
    yieldToUi: () => Promise<void>;
    isCancelled?: () => boolean;
  },
): Promise<LabelComposite | null> {
  // 前景の数え上げは ROI の数 × 全ボクセルで、82 件・3500 万ボクセルだと数秒かかる。1 件ごとに画面へ制御を返す。
  const counts: number[] = [];
  if (sources.length <= MAX_LABELS) {
    hooks.onScan?.(0, sources.length);
    for (let i = 0; i < sources.length; i++) {
      const cached = foregroundCache.has(sources[i].lv);
      counts.push(foregroundCount(sources[i].lv));
      hooks.onScan?.(i + 1, sources.length);
      if (!cached) {
        await hooks.yieldToUi();
        if (hooks.isCancelled?.()) return null;
      }
    }
  }
  const p = prepareCompose(grid, sources, counts);
  if (!p.ok) return p.result;
  const total = p.order.length;
  hooks.onProgress?.(0, total);
  for (let pos = 0; pos < total; pos++) {
    p.writeOne(p.order[pos], pos);
    hooks.onProgress?.(pos + 1, total);
    await hooks.yieldToUi();
    if (hooks.isCancelled?.()) return null;
  }
  return p.result;
}

function prepareCompose(
  grid: VolumeGeom,
  sources: LabelSource[],
  counts: number[],
): { ok: false; result: LabelComposite } | { ok: true; result: LabelComposite; order: number[]; writeOne: (si: number, pos: number) => void } {
  if (sources.length > MAX_LABELS) return { ok: false, result: { ok: false, reason: "too-many", count: sources.length } };
  const [nx, ny, nz] = grid.dims;
  const data = new Uint8Array(nx * ny * nz);
  // 書く順: ボクセル数の多い物から（少ない物が後から上書きして勝つ）。同数は渡した順。
  const order = sources.map((_, i) => i).sort((a, b) => counts[b] - counts[a] || a - b);
  const rank = new Array<number>(sources.length + 1).fill(0);
  const writeOne = (si: number, pos: number): void => {
    rank[si + 1] = pos + 1;
    const label = si + 1;
    const lv = sources[si].lv;
    if (counts[si] === 0) return;
    if (sameGrid(grid, lv.geom)) {
      const src = lv.data;
      for (let i = 0; i < src.length; i++) if (src[i] > 0) data[i] = label;
      return;
    }
    writeResampled(grid, data, lv, label);
  };
  return { ok: true, result: { ok: true, data, dims: [nx, ny, nz], ids: sources.map((s) => s.id), rank }, order, writeOne };
}

/** 格子の違う ROI を、表示の格子へ最近傍で写す（前景の外接箱が掛かる範囲だけ走査する）。 */
function writeResampled(grid: VolumeGeom, out: Uint8Array, lv: LabelVolume, label: number): void {
  const [nx, ny, nz] = grid.dims;
  const [sx, sy, sz] = lv.geom.dims;
  const src = lv.data;
  // ROI の前景の外接箱（ROI の添字）。
  let x0 = sx, y0 = sy, z0 = sz, x1 = -1, y1 = -1, z1 = -1;
  for (let k = 0; k < sz; k++)
    for (let j = 0; j < sy; j++) {
      const row = (k * sy + j) * sx;
      for (let i = 0; i < sx; i++)
        if (src[row + i] > 0) {
          if (i < x0) x0 = i;
          if (i > x1) x1 = i;
          if (j < y0) y0 = j;
          if (j > y1) y1 = j;
          if (k < z0) z0 = k;
          if (k > z1) z1 = k;
        }
    }
  if (x1 < 0) return;
  // 外接箱（ボクセルの外形＝中心 ±0.5）の 8 隅を表示の格子の添字へ写し、走査する範囲を決める。
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (const ci of [x0 - 0.5, x1 + 0.5])
    for (const cj of [y0 - 0.5, y1 + 0.5])
      for (const ck of [z0 - 0.5, z1 + 0.5]) {
        const v = worldToVoxel(grid, voxelToWorld(lv.geom, ci, cj, ck));
        for (let a = 0; a < 3; a++) {
          if (v[a] < lo[a]) lo[a] = v[a];
          if (v[a] > hi[a]) hi[a] = v[a];
        }
      }
  const gi0 = Math.max(0, Math.floor(lo[0])), gi1 = Math.min(nx - 1, Math.ceil(hi[0]));
  const gj0 = Math.max(0, Math.floor(lo[1])), gj1 = Math.min(ny - 1, Math.ceil(hi[1]));
  const gk0 = Math.max(0, Math.floor(lo[2])), gk1 = Math.min(nz - 1, Math.ceil(hi[2]));
  // 表示の添字 → ROI の添字は 1 次の式（どちらも患者座標の格子）。原点と 3 軸の増分を先に求める。
  const base = worldToVoxel(lv.geom, voxelToWorld(grid, 0, 0, 0));
  const ax = worldToVoxel(lv.geom, voxelToWorld(grid, 1, 0, 0)).map((v, a) => v - base[a]);
  const ay = worldToVoxel(lv.geom, voxelToWorld(grid, 0, 1, 0)).map((v, a) => v - base[a]);
  const az = worldToVoxel(lv.geom, voxelToWorld(grid, 0, 0, 1)).map((v, a) => v - base[a]);
  for (let k = gk0; k <= gk1; k++)
    for (let j = gj0; j <= gj1; j++) {
      const bx = base[0] + ay[0] * j + az[0] * k;
      const by = base[1] + ay[1] * j + az[1] * k;
      const bz = base[2] + ay[2] * j + az[2] * k;
      const row = (k * ny + j) * nx;
      for (let i = gi0; i <= gi1; i++) {
        const u = Math.round(bx + ax[0] * i);
        const v = Math.round(by + ax[1] * i);
        const w = Math.round(bz + ax[2] * i);
        if (u < 0 || v < 0 || w < 0 || u >= sx || v >= sy || w >= sz) continue;
        if (src[(w * sy + v) * sx + u] > 0) out[row + i] = label;
      }
    }
}

/**
 * ラベル番号の格子を {@link tdims} に間引く（値のテクスチャを箱平均で間引いたときに、同じ寸法へそろえる）。
 * 目標のセルが覆う元のボクセルの重み（箱平均と同じ）を番号ごとに足し、重みが最大の番号を採る。
 * 同点は、0 でない番号、次に {@link rank} の大きい番号。番号は補間しないので、入力に無い番号は出ない。
 */
export function downsampleLabels(
  data: Uint8Array,
  dims: [number, number, number],
  tdims: [number, number, number],
  rank?: number[],
): Uint8Array {
  const [nx, ny, nz] = dims;
  const [tx, ty, tz] = tdims;
  if (tx === nx && ty === ny && tz === nz) return data;
  const wx = axisWeights(nx, tx);
  const wy = axisWeights(ny, ty);
  const wz = axisWeights(nz, tz);
  const out = new Uint8Array(tx * ty * tz);
  const acc = new Float64Array(256);
  const touched: number[] = [];
  const better = (a: number, b: number): boolean => {
    // a が b より良いか（重みは同点のとき）
    if ((a !== 0) !== (b !== 0)) return a !== 0;
    return (rank?.[a] ?? 0) > (rank?.[b] ?? 0);
  };
  for (let z = 0; z < tz; z++) {
    const wzz = wz.weights[z];
    for (let y = 0; y < ty; y++) {
      const wyy = wy.weights[y];
      for (let x = 0; x < tx; x++) {
        const wxx = wx.weights[x];
        touched.length = 0;
        for (let c = 0; c < wzz.length; c++) {
          const kz = (wz.start[z] + c) * ny;
          for (let b = 0; b < wyy.length; b++) {
            const rowBase = (kz + wy.start[y] + b) * nx + wx.start[x];
            const wzy = wzz[c] * wyy[b];
            for (let a = 0; a < wxx.length; a++) {
              const l = data[rowBase + a];
              if (acc[l] === 0) touched.push(l);
              acc[l] += wzy * wxx[a];
            }
          }
        }
        let best = 0;
        let bestW = -1;
        for (const l of touched) {
          const w = acc[l];
          if (w > bestW + 1e-12 || (Math.abs(w - bestW) <= 1e-12 && better(l, best))) {
            best = l;
            bestW = w;
          }
          acc[l] = 0;
        }
        out[(z * ty + y) * tx + x] = best;
      }
    }
  }
  return out;
}
