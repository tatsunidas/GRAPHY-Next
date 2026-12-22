/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * CT ボリュームから「骨の塊」を求める純関数群（画面・患者座標への変換は呼ぶ側）。
 *
 * <p>入力はモダリティ値（HU）のボクセル配列・`dims`（nx, ny, nz）・`spacing`（mm）。添字は z-major
 * （`i + nx * (j + ny * k)`）。ここでは座標変換をしない（患者座標 LPS への往復は呼ぶ側の薄い層で行う）。
 *
 * <p>流れ: 造影した内腔の標本（{@link collectLumen}）→ しきい値 T（{@link thresholdFromLumen}）→ 標本の検査（{@link checkLumen}）→
 * T 以上の 6 連結の塊（{@link growAbove}）→ 中の空洞を埋める（{@link fillCavities}）→
 * 縁の幅を実測（{@link edgeWidth}）→ 縁の分だけ広げる（{@link dilateInBox}）→ 守る領域を差し引く →
 * 区間（{@link toRuns}）。重い処理は約 12 ms ごとに制御を戻す generator（`volumeSculpt` と同じ流儀。
 * yield する値は進み具合 0〜1、全体が分からない処理は 0）。
 *
 * <p>前提: 雑音が正規分布で場所によらず一定であること。CT（HU）以外では使えない。
 */
import type { Runs } from "./volumeSculpt";
import { squaredDistance, type Grid } from "../viewer/morphology";

type Dims = readonly [number, number, number];
type Vec3 = readonly [number, number, number];

/** 外接箱。各軸 [lo, hi)（hi は含まない）。 */
export interface Box {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  z0: number;
  z1: number;
}

/** generator が返す進み具合（0〜1。全体が分からない処理は 0）。 */
export type Tick = number;

// ───────────────────────── 共通の小物 ─────────────────────────

/** 画面へ制御を戻す間隔。1 フレーム（約 16 ms）に収まる値。 */
const YIELD_MS = 12;
/** 時計を見る頻度（反復回数）。毎回見ると時計の呼び出しが支配的になる。 */
const CLOCK_EVERY = 4096;

class Pacer {
  private t = performance.now();
  due(): boolean {
    const n = performance.now();
    if (n - this.t < YIELD_MS) return false;
    this.t = n;
    return true;
  }
}

/** ビット列（1 ボクセル 1 ビット）。 */
export class BitMask {
  readonly bits: Uint8Array;
  constructor(readonly length: number) {
    this.bits = new Uint8Array((length + 7) >> 3);
  }
  get(i: number): boolean {
    return (this.bits[i >> 3] & (1 << (i & 7))) !== 0;
  }
  set(i: number): void {
    this.bits[i >> 3] |= 1 << (i & 7);
  }
  clear(i: number): void {
    this.bits[i >> 3] &= ~(1 << (i & 7));
  }
  count(): number {
    let n = 0;
    for (let b = 0; b < this.bits.length; b++) {
      let v = this.bits[b];
      while (v) {
        v &= v - 1;
        n++;
      }
    }
    return n;
  }
  clone(): BitMask {
    const m = new BitMask(this.length);
    m.bits.set(this.bits);
    return m;
  }
}

/** 先頭から取り出す整数の待ち行列（環状・伸びる型付き配列）。残る大きさは前線の大きさ程度。 */
class RingQueue {
  private buf = new Int32Array(1024);
  private head = 0;
  size = 0;
  push(v: number): void {
    if (this.size === this.buf.length) this.grow();
    this.buf[(this.head + this.size) & (this.buf.length - 1)] = v;
    this.size++;
  }
  shift(): number {
    const v = this.buf[this.head];
    this.head = (this.head + 1) & (this.buf.length - 1);
    this.size--;
    return v;
  }
  private grow(): void {
    const next = new Int32Array(this.buf.length * 2);
    for (let i = 0; i < this.size; i++) next[i] = this.buf[(this.head + i) & (this.buf.length - 1)];
    this.buf = next;
    this.head = 0;
  }
}

/** 伸びる整数列。 */
class IntList {
  private buf = new Int32Array(1024);
  length = 0;
  push(a: number, b: number): void {
    if (this.length + 2 > this.buf.length) {
      const next = new Int32Array(this.buf.length * 2);
      next.set(this.buf);
      this.buf = next;
    }
    this.buf[this.length++] = a;
    this.buf[this.length++] = b;
  }
  toArray(): Int32Array {
    return this.buf.slice(0, this.length);
  }
}

const OFFSETS_6 = Int8Array.of(1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1);
const OFFSETS_26 = (() => {
  const o: number[] = [];
  for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (dx || dy || dz) o.push(dx, dy, dz);
  return Int8Array.from(o);
})();

function medianOfSorted(a: Float64Array, n = a.length): number {
  if (n === 0) return NaN;
  const m = n >> 1;
  return n & 1 ? a[m] : (a[m - 1] + a[m]) / 2;
}

function median(values: ArrayLike<number>): number {
  const a = Float64Array.from(values as ArrayLike<number>);
  a.sort();
  return medianOfSorted(a);
}

// ───────────────────────── 正規分布 ─────────────────────────

const SQRT2 = Math.SQRT2;
const SQRT_PI = Math.sqrt(Math.PI);
const SQRT_2PI = Math.sqrt(2 * Math.PI);

/** erfc(z)（z ≥ 0）。小さい z は正項だけの級数、大きい z は連分数（どちらも係数の暗記が要らない）。 */
function erfcPositive(z: number): number {
  if (z < 2.5) {
    // erf(z) = 2/√π · e^{-z²} Σ 2ⁿ z^{2n+1} / (1·3·…(2n+1))（全項が正なので桁落ちしない）
    let term = z;
    let sum = z;
    for (let n = 0; n < 200; n++) {
      term *= (2 * z * z) / (2 * n + 3);
      sum += term;
      if (term < sum * 1e-17) break;
    }
    return 1 - ((2 / SQRT_PI) * Math.exp(-z * z) * sum);
  }
  // erfc(z) = e^{-z²}/√π · 1/(z + (1/2)/(z + 1/(z + (3/2)/(z + …))))
  let t = z;
  for (let n = 80; n >= 1; n--) t = z + n / 2 / t;
  return Math.exp(-z * z) / (SQRT_PI * t);
}

/** 標準正規分布の上側確率 1 − Φ(x)。裾でも相対精度を保つ。 */
export function normalSf(x: number): number {
  if (x === Infinity) return 0;
  if (x === -Infinity) return 1;
  if (x < 0) return 1 - normalSf(-x);
  return 0.5 * erfcPositive(x / SQRT2);
}

/** 標準正規分布の累積確率 Φ(x)。 */
export function normalCdf(x: number): number {
  return normalSf(-x);
}

/** 標準正規分布の密度。 */
export function normalPdf(x: number): number {
  return Math.exp(-0.5 * x * x) / SQRT_2PI;
}

// Acklam の有理近似（相対誤差 1.15e-9）の係数。
const AQ_A = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
const AQ_B = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
const AQ_C = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
const AQ_D = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];

/** 標準正規分布の分位点 Φ⁻¹(p)（Acklam の近似＋ Halley 法 1 回）。 */
export function normalQuantile(p: number): number {
  if (!(p >= 0 && p <= 1)) throw new RangeError("p must be in [0, 1]");
  if (p === 0) return -Infinity;
  if (p === 1) return Infinity;
  const plow = 0.02425;
  let x: number;
  if (p < plow) {
    const q = Math.sqrt(-2 * Math.log(p));
    x = (((((AQ_C[0] * q + AQ_C[1]) * q + AQ_C[2]) * q + AQ_C[3]) * q + AQ_C[4]) * q + AQ_C[5]) / ((((AQ_D[0] * q + AQ_D[1]) * q + AQ_D[2]) * q + AQ_D[3]) * q + 1);
  } else if (p > 1 - plow) {
    const q = Math.sqrt(-2 * Math.log(1 - p));
    x = -(((((AQ_C[0] * q + AQ_C[1]) * q + AQ_C[2]) * q + AQ_C[3]) * q + AQ_C[4]) * q + AQ_C[5]) / ((((AQ_D[0] * q + AQ_D[1]) * q + AQ_D[2]) * q + AQ_D[3]) * q + 1);
  } else {
    const q = p - 0.5;
    const r = q * q;
    x = ((((((AQ_A[0] * r + AQ_A[1]) * r + AQ_A[2]) * r + AQ_A[3]) * r + AQ_A[4]) * r + AQ_A[5]) * q) / (((((AQ_B[0] * r + AQ_B[1]) * r + AQ_B[2]) * r + AQ_B[3]) * r + AQ_B[4]) * r + 1);
  }
  const e = normalCdf(x) - p;
  const u = (e * SQRT_2PI) * Math.exp((x * x) / 2);
  return x - u / (1 + (x * u) / 2);
}

// ───────────────────────── 内腔の標本としきい値 ─────────────────────────

/**
 * 標本の大きさ。σ の推定の相対標準誤差は ≈ 1/√(2n) なので、1% 以下にするには n ≥ 5000。
 */
export const LUMEN_MIN_SAMPLES = 5000;
/** 標本の窓（中央値 ± 3·σ̂）と、N_v を数える窓（μ ± 3σ）の幅。 */
const WINDOW_SIGMA = 3;
/** ロバストな σ̂ = 1.4826·MAD（正規分布で MAD = σ/1.4826）。 */
const MAD_TO_SIGMA = 1.4826;
/** 窓の中央値・σ̂ を作り直す間隔（採用した個数）。最初の窓もこの個数で作る。 */
const WINDOW_UPDATE = 100;

export interface LumenSample {
  /** 採用した値（最後の窓の中だけ）。 */
  values: Float64Array;
  /** 採用したボクセルの添字（`values` と同じ順）。画面で標本の場所を見せる。 */
  indices: Int32Array;
  n: number;
  /** 最後の窓の中央値と σ̂（=1.4826·MAD）。 */
  median: number;
  sigmaHat: number;
}

export type LumenResult =
  | ({ ok: true } & LumenSample)
  | { ok: false; reason: "bad-seed" | "insufficient" | "zero-variance"; n: number };

/**
 * 自分を除く 26 近傍の平均。ボリュームの端や有限でない値で近傍が欠けるときは、あるものだけで平均する
 * （点が少ない分ばらつきは大きいが、同じ窓で判定する）。1 つも無ければ NaN（標本にしない）。
 */
function neighbourMean(data: ArrayLike<number>, [nx, ny, nz]: Dims, p: number): number {
  const i = p % nx;
  const r = (p - i) / nx;
  const j = r % ny;
  const k = (r - j) / ny;
  let sum = 0;
  let n = 0;
  for (let z = Math.max(0, k - 1); z <= Math.min(nz - 1, k + 1); z++)
    for (let y = Math.max(0, j - 1); y <= Math.min(ny - 1, j + 1); y++)
      for (let x = Math.max(0, i - 1); x <= Math.min(nx - 1, i + 1); x++) {
        const q = x + nx * (y + ny * z);
        if (q === p || !Number.isFinite(data[q])) continue;
        sum += data[q];
        n++;
      }
  return n ? sum / n : NaN;
}

/** 中央値と σ̂ = 1.4826·MAD。 */
function robustStats(values: Float64Array): [number, number] {
  values.sort();
  const med = medianOfSorted(values);
  const dev = new Float64Array(values.length);
  for (let i = 0; i < dev.length; i++) dev[i] = Math.abs(values[i] - med);
  dev.sort();
  return [med, MAD_TO_SIGMA * medianOfSorted(dev)];
}

/**
 * 拾った点から 6 連結で近い順に、値が「中央値 ± 3·σ̂」に入る所を広げる。そのうち、自分を除く 26 近傍の
 * 平均が「近傍平均の中央値 ± 3·σ̂（近傍平均のばらつきから実測）」に入る点だけを標本にする。
 * 壁の近くの中間の値（部分容積）は、1 点の値では内腔の雑音と区別できなくても、周りの平均には現れる。
 * 判定に自分の値を使わないので、白色雑音では標本の値は偏らない。
 * σ̂ = 1.4826·MAD は {@link WINDOW_UPDATE} 個広げるごとに更新し、そのたびに選び直す。
 * {@link LUMEN_MIN_SAMPLES} 個に届かなければ `insufficient`、σ̂ = 0 なら `zero-variance`（しきい値を作らない）。
 */
export function collectLumen(data: ArrayLike<number>, dims: Dims, seedIdx: number, nReq = LUMEN_MIN_SAMPLES): LumenResult {
  const [nx, ny, nz] = dims;
  const N = nx * ny * nz;
  nReq = Math.max(nReq, WINDOW_UPDATE);
  if (!Number.isInteger(seedIdx) || seedIdx < 0 || seedIdx >= N || !Number.isFinite(data[seedIdx])) return { ok: false, reason: "bad-seed", n: 0 };
  const visited = new BitMask(N);
  const q = new RingQueue();
  visited.set(seedIdx);
  q.push(seedIdx);
  // 広げた点（値が窓の中）の値と近傍平均。標本はこのうち近傍平均も窓の中のもの。
  let grown: { p: number; v: number; around: number }[] = [];
  let sample: { p: number; v: number }[] = [];
  let med = NaN;
  let sig = NaN;
  let aroundMed = NaN;
  let aroundSig = NaN;
  let haveWindow = false;
  let sinceUpdate = 0;
  const inValueWindow = (v: number) => Math.abs(v - med) <= WINDOW_SIGMA * sig;
  const inAroundWindow = (a: number) => Math.abs(a - aroundMed) <= WINDOW_SIGMA * aroundSig;

  const update = (): "ok" | "zero" => {
    [med, sig] = robustStats(Float64Array.from(grown, (g) => g.v));
    if (!(sig > 0)) return "zero";
    [aroundMed, aroundSig] = robustStats(Float64Array.from(grown.filter((g) => Number.isFinite(g.around)), (g) => g.around));
    haveWindow = true;
    grown = grown.filter((g) => inValueWindow(g.v));
    sample = [];
    for (const g of grown) if (inAroundWindow(g.around)) sample.push(g);
    sinceUpdate = 0;
    return "ok";
  };

  while (q.size > 0) {
    const p = q.shift();
    const v = data[p];
    if (haveWindow && !inValueWindow(v)) continue;
    if (!Number.isFinite(v)) continue;
    const around = neighbourMean(data, dims, p);
    grown.push({ p, v, around });
    if (haveWindow && inAroundWindow(around)) sample.push({ p, v });
    sinceUpdate++;
    if (sinceUpdate >= WINDOW_UPDATE) {
      if (update() === "zero") return { ok: false, reason: "zero-variance", n: grown.length };
      if (sample.length >= nReq) break;
    }
    const i = p % nx;
    const r = (p - i) / nx;
    const j = r % ny;
    const k = (r - j) / ny;
    for (let o = 0; o < 18; o += 3) {
      const x = i + OFFSETS_6[o];
      const y = j + OFFSETS_6[o + 1];
      const z = k + OFFSETS_6[o + 2];
      if (x < 0 || x >= nx || y < 0 || y >= ny || z < 0 || z >= nz) continue;
      const n = x + nx * (y + ny * z);
      if (visited.get(n)) continue;
      visited.set(n);
      q.push(n);
    }
  }
  if (sample.length < nReq) {
    // 広げ切った（または窓が一度も作れなかった）。最後の窓で数え直す。
    if (grown.length >= 2 && update() === "zero") return { ok: false, reason: "zero-variance", n: grown.length };
    if (sample.length < nReq) return { ok: false, reason: "insufficient", n: haveWindow ? sample.length : grown.length };
  }
  return { ok: true, values: Float64Array.from(sample, (s) => s.v), indices: Int32Array.from(sample, (s) => s.p), n: sample.length, median: med, sigmaHat: sig };
}

/** しきい値の導出の結果。画面には n・mean・sd・k・T・expectedFalse を出す。 */
export interface BoneThreshold {
  n: number;
  mean: number;
  sd: number;
  /** ボリュームで mean ± 3·sd に入るボクセル数（内腔ボクセル数の上限の見積もり）。 */
  nv: number;
  k: number;
  T: number;
  /** 雑音で T を超えて誤って消える内腔ボクセルの期待値 = N_v·(1−Φ(k))。 */
  expectedFalse: number;
  /** 打ち切った標本の分散を戻す係数（打ち切り正規分布の分散比）。 */
  truncationRatio: number;
  /** T を手で与えたか。 */
  manual: boolean;
}

/** ±c·σ で打ち切った正規分布の分散比 1 − 2cφ(c)/(2Φ(c)−1)。c = 3 で 0.9733。 */
export function truncatedVarianceRatio(c = WINDOW_SIGMA): number {
  return 1 - (2 * c * normalPdf(c)) / (1 - 2 * normalSf(c));
}

/**
 * 内腔の標本からしきい値 T を決める。
 * <ul>
 *   <li>μ = 標本平均、σ = 標本の標準偏差。標本は ±3σ̂ で打ち切っているので、分散を打ち切り正規分布の分散比で割って戻す。</li>
 *   <li>N_v = ボリュームで μ ± 3σ に入るボクセル数。k = Φ⁻¹(1 − 1/N_v)、T = μ + kσ。
 *       意味は「雑音で T を超えて誤って消える内腔ボクセルが期待値で 1 個以下」。</li>
 * </ul>
 */
export function thresholdFromLumen(sample: ArrayLike<number>, data: ArrayLike<number>): BoneThreshold {
  const n = sample.length;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += sample[i];
  const mean = sum / n;
  let ss = 0;
  for (let i = 0; i < n; i++) ss += (sample[i] - mean) * (sample[i] - mean);
  const truncationRatio = truncatedVarianceRatio();
  const sd = Math.sqrt(ss / (n - 1) / truncationRatio);
  const lo = mean - WINDOW_SIGMA * sd;
  const hi = mean + WINDOW_SIGMA * sd;
  let nv = 0;
  for (let i = 0; i < data.length; i++) {
    const v = data[i];
    if (v >= lo && v <= hi) nv++;
  }
  nv = Math.max(nv, 2);
  const k = -normalQuantile(1 / nv);
  return { n, mean, sd, nv, k, T: mean + k * sd, expectedFalse: nv * normalSf(k), truncationRatio, manual: false };
}

/** T を手で与えたときの k と期待誤除去数（手入力として記録する）。 */
export function withManualThreshold(t: BoneThreshold, T: number): BoneThreshold {
  const k = (T - t.mean) / t.sd;
  return { ...t, T, k, expectedFalse: t.nv * normalSf(k), manual: true };
}

// ───────────────────────── 標本の検査 ─────────────────────────

/** 造影していない軟部組織の値の範囲（HU）。画像の雑音はここで測る。 */
const SOFT_TISSUE_HU = [0, 100] as const;
/**
 * 内腔の下端（平均 − 3·SD）はこれより上でなければならない（HU）。造影していない筋・血液（30〜60 HU 台）より上、
 * という意味の値。公開の頭頸部 CTA では、静脈以外の組織の下端は最大 51 HU、きれいな動脈の標本は 330 HU 以上で、
 * その間のどこに置いても判定は同じ。造影の弱い CT（内腔 200 HU・SD 40 HU）の下端 80 HU も通る。
 */
export const LUMEN_FLOOR_HU = 70;
/**
 * 内腔の SD はこの画像の雑音の何倍までか。内腔は一様な液体なので、ばらつきは雑音の程度になる。
 * 公開の頭頸部 CTA（雑音 18 HU）では、きれいな動脈の標本の SD は 26〜46 HU、下端の検査を通る緻密骨は 65 HU 以上。
 */
export const LUMEN_NOISE_FACTOR = WINDOW_SIGMA;
/** 雑音の推定に見るボクセル数の目安（等間隔に抜き出す）と、推定に要る軟部のボクセル数。 */
const NOISE_PROBES = 200_000;
const NOISE_MIN_SOFT = 100;

/**
 * 画像の雑音の SD の推定: 値が軟部の範囲にあるボクセルの、3×3×3 の SD の中央値（境界のボクセルは少数なので
 * 中央値はぶれない）。軟部がほとんど無ければ null（雑音の検査はしない）。
 */
export function softTissueNoise(data: ArrayLike<number>, dims: Dims): number | null {
  const [nx, ny, nz] = dims;
  const N = nx * ny * nz;
  // 奇数の間隔にする（行の長さ 512 などと揃って同じ列ばかりを見ないように）。
  const stride = Math.max(1, Math.floor(N / NOISE_PROBES)) | 1;
  const sds: number[] = [];
  for (let p = 0; p < N; p += stride) {
    if (!(data[p] >= SOFT_TISSUE_HU[0] && data[p] <= SOFT_TISSUE_HU[1])) continue;
    const i = p % nx;
    const r = (p - i) / nx;
    const j = r % ny;
    const k = (r - j) / ny;
    let n = 0;
    let sum = 0;
    let squares = 0;
    for (let z = Math.max(0, k - 1); z <= Math.min(nz - 1, k + 1); z++)
      for (let y = Math.max(0, j - 1); y <= Math.min(ny - 1, j + 1); y++)
        for (let x = Math.max(0, i - 1); x <= Math.min(nx - 1, i + 1); x++) {
          const v = data[x + nx * (y + ny * z)];
          n++;
          sum += v;
          squares += v * v;
        }
    sds.push(Math.sqrt(Math.max(0, squares / n - (sum / n) ** 2)));
  }
  const noise = sds.length >= NOISE_MIN_SOFT ? median(sds) : 0;
  return noise > 0 ? noise : null;
}

/**
 * 標本が造影された内腔と言えるか。言えれば null。
 * `dim` = 下端が軟部と重なる（軟部・脂肪・気道・海綿骨・混ざった標本）。
 * `uneven` = ばらつきが雑音より大きい（緻密骨・石灰化・混ざった標本）。
 * 静脈は動脈と値も形も同じなので区別できない。
 */
export function checkLumen(stats: { mean: number; sd: number }, noise: number | null): "dim" | "uneven" | null {
  if (!(stats.mean - WINDOW_SIGMA * stats.sd > LUMEN_FLOOR_HU)) return "dim";
  if (noise !== null && stats.sd > LUMEN_NOISE_FACTOR * noise) return "uneven";
  return null;
}

// ───────────────────────── 起点・領域成長 ─────────────────────────

/**
 * 画面で拾った点は血管の表面（部分容積）にあるので、視線の奥へ `maxMm` まで進み、3×3×3 の値のばらつきが
 * 最小のボクセル（内側の一様な所）を返す。`accept` を渡すと、その値のボクセルだけを候補にする。
 *
 * @param start 拾った点（添字座標・小数）
 * @param dirMm 視線の向き（添字の各軸に沿った mm の成分。長さは問わない）
 */
export function findInteriorAlongRay(
  data: ArrayLike<number>,
  dims: Dims,
  spacing: Vec3,
  start: Vec3,
  dirMm: Vec3,
  maxMm: number,
  accept?: (value: number) => boolean,
): number | null {
  const [nx, ny, nz] = dims;
  const len = Math.hypot(dirMm[0], dirMm[1], dirMm[2]);
  if (!(len > 0)) return null;
  const step = Math.min(spacing[0], spacing[1], spacing[2]) / 2;
  let best: number | null = null;
  let bestVar = Infinity;
  for (let s = 0; s <= maxMm + 1e-9; s += step) {
    const i = Math.round(start[0] + (dirMm[0] / len) * (s / spacing[0]));
    const j = Math.round(start[1] + (dirMm[1] / len) * (s / spacing[1]));
    const k = Math.round(start[2] + (dirMm[2] / len) * (s / spacing[2]));
    if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) continue;
    const at = i + nx * (j + ny * k);
    if (accept && !accept(data[at])) continue;
    let n = 0;
    let sum = 0;
    let squares = 0;
    for (let z = Math.max(0, k - 1); z <= Math.min(nz - 1, k + 1); z++)
      for (let y = Math.max(0, j - 1); y <= Math.min(ny - 1, j + 1); y++)
        for (let x = Math.max(0, i - 1); x <= Math.min(nx - 1, i + 1); x++) {
          const v = data[x + nx * (y + ny * z)];
          n++;
          sum += v;
          squares += v * v;
        }
    const variance = squares / n - (sum / n) ** 2;
    if (variance < bestVar) {
      bestVar = variance;
      best = at;
    }
  }
  return best;
}

/**
 * 拾った点の近くで最初に T 以上になるボクセルを、近い順（mm）に探す。拾った点は縁の部分容積にあることが多い。
 * `maxMm` 以内に無ければ null。
 */
export function findSeedAbove(data: ArrayLike<number>, dims: Dims, spacing: Vec3, idx: number, T: number, maxMm: number): number | null {
  const [nx, ny, nz] = dims;
  if (idx < 0 || idx >= nx * ny * nz) return null;
  if (data[idx] >= T) return idx;
  const ci = idx % nx;
  const r = (idx - ci) / nx;
  const cj = r % ny;
  const ck = (r - cj) / ny;
  const rx = Math.ceil(maxMm / spacing[0]);
  const ry = Math.ceil(maxMm / spacing[1]);
  const rz = Math.ceil(maxMm / spacing[2]);
  let best = -1;
  let bestD = maxMm * maxMm;
  for (let k = Math.max(0, ck - rz); k <= Math.min(nz - 1, ck + rz); k++) {
    const dz = (k - ck) * spacing[2];
    for (let j = Math.max(0, cj - ry); j <= Math.min(ny - 1, cj + ry); j++) {
      const dy = (j - cj) * spacing[1];
      for (let i = Math.max(0, ci - rx); i <= Math.min(nx - 1, ci + rx); i++) {
        const dx = (i - ci) * spacing[0];
        const d = dx * dx + dy * dy + dz * dz;
        if (d > bestD) continue;
        const n = i + nx * (j + ny * k);
        if (data[n] >= T && (best < 0 || d < bestD)) {
          best = n;
          bestD = d;
        }
      }
    }
  }
  return best < 0 ? null : best;
}

export interface GrowResult {
  mask: BitMask;
  box: Box;
  count: number;
}

/**
 * 起点から T 以上のボクセルを広げる（既定は 6 連結。26 連結は斜めに触れた石灰化・濃い静脈まで繋げるので採らない）。
 * 訪問済みは結果のビット列そのもの（待ち行列は環状の型付き配列）。起点が T 未満なら null。
 */
export function* growAbove(
  data: ArrayLike<number>,
  dims: Dims,
  seedIdx: number,
  T: number,
  opts: { connectivity?: 6 | 26 } = {},
): Generator<Tick, GrowResult | null> {
  const [nx, ny, nz] = dims;
  const N = nx * ny * nz;
  if (!(seedIdx >= 0 && seedIdx < N) || !(data[seedIdx] >= T)) return null;
  const offs = opts.connectivity === 26 ? OFFSETS_26 : OFFSETS_6;
  const mask = new BitMask(N);
  const q = new RingQueue();
  const box: Box = { x0: nx, x1: 0, y0: ny, y1: 0, z0: nz, z1: 0 };
  let count = 0;
  const take = (n: number, i: number, j: number, k: number) => {
    mask.set(n);
    count++;
    if (i < box.x0) box.x0 = i;
    if (i + 1 > box.x1) box.x1 = i + 1;
    if (j < box.y0) box.y0 = j;
    if (j + 1 > box.y1) box.y1 = j + 1;
    if (k < box.z0) box.z0 = k;
    if (k + 1 > box.z1) box.z1 = k + 1;
    q.push(n);
  };
  {
    const i = seedIdx % nx;
    const r = (seedIdx - i) / nx;
    const j = r % ny;
    take(seedIdx, i, j, (r - j) / ny);
  }
  const pacer = new Pacer();
  let c = 0;
  while (q.size > 0) {
    const p = q.shift();
    const i = p % nx;
    const r = (p - i) / nx;
    const j = r % ny;
    const k = (r - j) / ny;
    for (let o = 0; o < offs.length; o += 3) {
      const x = i + offs[o];
      const y = j + offs[o + 1];
      const z = k + offs[o + 2];
      if (x < 0 || x >= nx || y < 0 || y >= ny || z < 0 || z >= nz) continue;
      const n = x + nx * (y + ny * z);
      if (mask.get(n) || !(data[n] >= T)) continue;
      take(n, x, y, z);
    }
    if ((++c & (CLOCK_EVERY - 1)) === 0 && pacer.due()) yield 0;
  }
  return { mask, box, count };
}

/**
 * 値が [lo, T) の 6 連結領域（守る血管）。起点の値がその範囲に無ければ null。
 * 骨の縁の部分容積の殻（lo 以上 T 未満）にもつながるので、骨に漏れうるが、漏れても骨が残って見えるだけ（安全側）。
 */
export function* protectRegion(data: ArrayLike<number>, dims: Dims, seedIdx: number, lo: number, T: number): Generator<Tick, { mask: BitMask; count: number } | null> {
  const [nx, ny, nz] = dims;
  const N = nx * ny * nz;
  const inRange = (v: number) => v >= lo && v < T;
  if (!(seedIdx >= 0 && seedIdx < N) || !inRange(data[seedIdx])) return null;
  const mask = new BitMask(N);
  const q = new RingQueue();
  mask.set(seedIdx);
  q.push(seedIdx);
  let count = 1;
  const pacer = new Pacer();
  let c = 0;
  while (q.size > 0) {
    const p = q.shift();
    const i = p % nx;
    const r = (p - i) / nx;
    const j = r % ny;
    const k = (r - j) / ny;
    for (let o = 0; o < 18; o += 3) {
      const x = i + OFFSETS_6[o];
      const y = j + OFFSETS_6[o + 1];
      const z = k + OFFSETS_6[o + 2];
      if (x < 0 || x >= nx || y < 0 || y >= ny || z < 0 || z >= nz) continue;
      const n = x + nx * (y + ny * z);
      if (mask.get(n) || !inRange(data[n])) continue;
      mask.set(n);
      count++;
      q.push(n);
    }
    if ((++c & (CLOCK_EVERY - 1)) === 0 && pacer.due()) yield 0;
  }
  return { mask, count };
}

// ───────────────────────── 空洞の埋め ─────────────────────────

/**
 * 外接箱（+1 の余白）の中で、外周と 6 連結でつながらない背景を前景にする（`mask` をその場で書き換える）。
 * 髄質のように内腔と値が重なる所を埋める。保護領域を含む空洞は埋めない。埋めたボクセル数を返す。
 * ボリュームの外は背景なので、ボリュームの端で開いている腔は埋まらない。
 */
export function* fillCavities(mask: BitMask, dims: Dims, box: Box, protect?: BitMask | null): Generator<Tick, number> {
  const [nx, ny, nz] = dims;
  const wx = box.x1 - box.x0 + 2;
  const wy = box.y1 - box.y0 + 2;
  const wz = box.z1 - box.z0 + 2;
  const ox = box.x0 - 1;
  const oy = box.y0 - 1;
  const oz = box.z0 - 1;
  const seen = new BitMask(wx * wy * wz);
  const wxy = wx * wy;
  /** 局所の添字 → 全体の添字（ボリュームの外は -1）。 */
  const global = (lx: number, ly: number, lz: number): number => {
    const x = ox + lx;
    const y = oy + ly;
    const z = oz + lz;
    return x < 0 || x >= nx || y < 0 || y >= ny || z < 0 || z >= nz ? -1 : x + nx * (y + ny * z);
  };
  const isFg = (lx: number, ly: number, lz: number): boolean => {
    const g = global(lx, ly, lz);
    return g >= 0 && mask.get(g);
  };
  const pacer = new Pacer();
  let c = 0;
  const q = new RingQueue();

  // 背景を 6 連結で広げる。`fill` なら前景にしながら（seen は立っている背景だけを通る）。
  function* flood(start: number, fill: boolean): Generator<Tick, { count: number; hitProtect: boolean }> {
    let count = 0;
    let hit = false;
    if (!fill) seen.set(start);
    q.push(start);
    if (fill) {
      const lx = start % wx;
      const r = (start - lx) / wx;
      const ly = r % wy;
      const g = global(lx, ly, (r - ly) / wy);
      if (g >= 0) mask.set(g);
      count++;
    }
    while (q.size > 0) {
      const p = q.shift();
      const lx = p % wx;
      const r = (p - lx) / wx;
      const ly = r % wy;
      const lz = (r - ly) / wy;
      if (!fill && protect) {
        const g = global(lx, ly, lz);
        if (g >= 0 && protect.get(g)) hit = true;
      }
      for (let o = 0; o < 18; o += 3) {
        const x = lx + OFFSETS_6[o];
        const y = ly + OFFSETS_6[o + 1];
        const z = lz + OFFSETS_6[o + 2];
        if (x < 0 || x >= wx || y < 0 || y >= wy || z < 0 || z >= wz) continue;
        const n = x + wx * y + wxy * z;
        if (fill) {
          if (!seen.get(n) || isFg(x, y, z)) continue;
          const g = global(x, y, z);
          if (g >= 0) mask.set(g);
          count++;
          q.push(n);
        } else {
          if (seen.get(n) || isFg(x, y, z)) continue;
          seen.set(n);
          q.push(n);
        }
      }
      if ((++c & (CLOCK_EVERY - 1)) === 0 && pacer.due()) yield 0;
    }
    return { count, hitProtect: hit };
  }

  // 余白の層は全部背景で、つながっている。角から広げれば外周と 6 連結の背景が全部 seen になる。
  yield* flood(0, false);
  let filled = 0;
  for (let lz = 1; lz < wz - 1; lz++) {
    for (let ly = 1; ly < wy - 1; ly++) {
      for (let lx = 1; lx < wx - 1; lx++) {
        const n = lx + wx * ly + wxy * lz;
        if (seen.get(n) || isFg(lx, ly, lz)) continue;
        // 外周とつながらない背景の 1 成分。seen は 1 回目で立てる（外周と区別できるように 2 回目で前景にする）。
        const first = yield* flood(n, false);
        if (!first.hitProtect) filled += (yield* flood(n, true)).count;
      }
    }
    if (lz % 8 === 0) yield lz / wz;
  }
  return filled;
}

// ───────────────────────── 縁の幅 ─────────────────────────

export interface EdgeOptions {
  /** 縁の幅の上限（mm）。これ以内に μ−3σ を下回らない線は数えない（血管に接している）。 */
  lMaxMm: number;
  /** 線に沿う刻み（mm）。既定は最小間隔の 1/2。 */
  stepMm?: number;
  /** 調べる線の本数の上限。表面ボクセルがこれを超えるときは等間隔に間引く。 */
  maxLines?: number;
  /** これより有効な線が少なければ測れなかったとする。 */
  minLines?: number;
}

/**
 * 線の本数の既定。中央値の標準誤差は ≈ 1.2533·s/√n（s は幅のばらつき）。上限 20000 で s の 0.9%、
 * 下限 200 で s の 9%（s が縁の幅 r の 3 割程度なら r の 3%）。
 */
export const EDGE_MAX_LINES = 20000;
export const EDGE_MIN_LINES = 200;

export type EdgeResult =
  | {
      ok: true;
      /** 縁の幅 r（mm）。T を切る点から μ−3σ を下回る点までの距離の中央値。 */
      rMm: number;
      /** 広げる距離（mm）。表面ボクセルの中心から μ−3σ を下回る点までの距離の中央値（= r + 中心から T を切る点まで）。 */
      dilationMm: number;
      valid: number;
      /** L_max 以内に下回らない・ボリュームの外へ出た・勾配が 0 の線の数。 */
      excluded: number;
      evaluated: number;
    }
  | { ok: false; reason: "insufficient-lines"; valid: number; excluded: number; evaluated: number };

/**
 * 塊の表面ボクセルで、値の勾配（中心差分・mm）の外向きに線を引き（トリリニア）、T を切る点から
 * μ−3σ を下回る点までの距離を測り、中央値を縁の幅 r とする（雑音で内腔と区別できない縁の幅）。
 */
export function* edgeWidth(
  data: ArrayLike<number>,
  dims: Dims,
  spacing: Vec3,
  mask: BitMask,
  box: Box,
  stats: { mean: number; sd: number; T: number },
  opts: EdgeOptions,
): Generator<Tick, EdgeResult> {
  const [nx, ny, nz] = dims;
  const nxy = nx * ny;
  const maxLines = opts.maxLines ?? EDGE_MAX_LINES;
  const minLines = opts.minLines ?? EDGE_MIN_LINES;
  const h = opts.stepMm ?? Math.min(spacing[0], spacing[1], spacing[2]) / 2;
  const { T } = stats;
  const lo = stats.mean - WINDOW_SIGMA * stats.sd;
  const pacer = new Pacer();
  let c = 0;

  const isSurface = (i: number, j: number, k: number, n: number): boolean => {
    if (i > 0 && !mask.get(n - 1)) return true;
    if (i < nx - 1 && !mask.get(n + 1)) return true;
    if (j > 0 && !mask.get(n - nx)) return true;
    if (j < ny - 1 && !mask.get(n + nx)) return true;
    if (k > 0 && !mask.get(n - nxy)) return true;
    if (k < nz - 1 && !mask.get(n + nxy)) return true;
    return false;
  };
  const scan = function* (visit: (i: number, j: number, k: number, n: number) => void): Generator<Tick, void> {
    for (let k = box.z0; k < box.z1; k++) {
      for (let j = box.y0; j < box.y1; j++) {
        let n = box.x0 + nx * (j + ny * k);
        for (let i = box.x0; i < box.x1; i++, n++) {
          if (mask.get(n) && isSurface(i, j, k, n)) visit(i, j, k, n);
        }
        if ((++c & 255) === 0 && pacer.due()) yield 0;
      }
    }
  };

  let surface = 0;
  yield* scan(() => void surface++);
  const stride = Math.max(1, Math.ceil(surface / maxLines));

  const rs: number[] = [];
  const dLs: number[] = [];
  let evaluated = 0;
  let excluded = 0;
  let seen = 0;

  /** トリリニア補間（添字座標）。外なら NaN。 */
  const sample = (fx: number, fy: number, fz: number): number => {
    if (fx < 0 || fy < 0 || fz < 0 || fx > nx - 1 || fy > ny - 1 || fz > nz - 1) return NaN;
    const i0 = Math.min(Math.floor(fx), nx - 2 < 0 ? 0 : nx - 2);
    const j0 = Math.min(Math.floor(fy), ny - 2 < 0 ? 0 : ny - 2);
    const k0 = Math.min(Math.floor(fz), nz - 2 < 0 ? 0 : nz - 2);
    const tx = fx - i0;
    const ty = fy - j0;
    const tz = fz - k0;
    const b = i0 + nx * j0 + nxy * k0;
    const i1 = nx > 1 ? 1 : 0;
    const j1 = ny > 1 ? nx : 0;
    const k1 = nz > 1 ? nxy : 0;
    const c00 = data[b] * (1 - tx) + data[b + i1] * tx;
    const c10 = data[b + j1] * (1 - tx) + data[b + j1 + i1] * tx;
    const c01 = data[b + k1] * (1 - tx) + data[b + k1 + i1] * tx;
    const c11 = data[b + j1 + k1] * (1 - tx) + data[b + j1 + k1 + i1] * tx;
    return (c00 * (1 - ty) + c10 * ty) * (1 - tz) + (c01 * (1 - ty) + c11 * ty) * tz;
  };

  yield* scan((i, j, k, n) => {
    if (seen++ % stride !== 0) return;
    evaluated++;
    if (i < 1 || j < 1 || k < 1 || i > nx - 2 || j > ny - 2 || k > nz - 2) {
      excluded++;
      return;
    }
    const gx = (data[n + 1] - data[n - 1]) / (2 * spacing[0]);
    const gy = (data[n + nx] - data[n - nx]) / (2 * spacing[1]);
    const gz = (data[n + nxy] - data[n - nxy]) / (2 * spacing[2]);
    const g = Math.hypot(gx, gy, gz);
    if (!(g > 0)) {
      excluded++;
      return;
    }
    // 外向き = 値が下がる向き。添字座標の増分に直す。
    const ux = -gx / g / spacing[0];
    const uy = -gy / g / spacing[1];
    const uz = -gz / g / spacing[2];
    let prev = data[n];
    if (!(prev >= T)) {
      excluded++;
      return;
    }
    let dT = NaN;
    let dL = NaN;
    const sMax = 2 * opts.lMaxMm + 2 * h;
    for (let s = h; s <= sMax; s += h) {
      const v = sample(i + ux * s, j + uy * s, k + uz * s);
      if (Number.isNaN(v)) break;
      if (Number.isNaN(dT)) {
        if (v < T) dT = s - h + (h * (prev - T)) / (prev - v);
      }
      if (!Number.isNaN(dT)) {
        if (v < lo) {
          // T を切った後で初めて lo を下回る標本。直前の標本との線形補間（T を切った標本自身なら dT 側へ）。
          const a = Math.max(prev, lo);
          dL = Math.max(dT, s - h + (h * (a - lo)) / (a - v));
          break;
        }
        if (s - dT > opts.lMaxMm + h) break;
      }
      prev = v;
    }
    if (Number.isNaN(dL) || dL - dT > opts.lMaxMm) {
      excluded++;
      return;
    }
    rs.push(dL - dT);
    dLs.push(dL);
  });

  if (rs.length < minLines) return { ok: false, reason: "insufficient-lines", valid: rs.length, excluded, evaluated };
  return { ok: true, rMm: median(rs), dilationMm: median(dLs), valid: rs.length, excluded, evaluated };
}

/**
 * 縁の幅の上限 L_max（mm）の既定。固定の mm ではなくボクセル間隔から導く。
 * 値の根拠は `boneRemoval.lmax.test.ts` の掃引（既定値の節を参照）。
 */
export function defaultLMaxMm(spacing: Vec3): number {
  return LMAX_VOXELS * Math.max(spacing[0], spacing[1], spacing[2]);
}
/** L_max を最大の画素間隔の何倍にするか（掃引の結果で決めた値）。 */
const LMAX_VOXELS = 4;

// ───────────────────────── 膨張 ─────────────────────────

/** 距離変換 1 回分の作業域の大きさの目安（ボクセル数）。実測（512×512×300）で 1 回の同期区間が約 40〜70 ms（200 万だと約 150 ms）。 */
const SLAB_VOXELS = 500_000;

/**
 * `mask` を `radiusMm`（mm・不等間隔もそのまま）だけ広げた新しいビット列を返す。
 * 外接箱 + r の作業域だけを、z 方向の薄い板に分けて二乗距離変換する（板の上下に r を覆う余白をつけるので
 * 全体で変換したのと同じ結果。作業メモリは板の大きさで決まる）。
 */
export function* dilateInBox(mask: BitMask, dims: Dims, spacing: Vec3, box: Box, radiusMm: number, slabVoxels = SLAB_VOXELS): Generator<Tick, BitMask> {
  const [nx, ny, nz] = dims;
  const out = mask.clone();
  if (!(radiusMm > 0)) return out;
  const mx = Math.ceil(radiusMm / spacing[0]) + 1;
  const my = Math.ceil(radiusMm / spacing[1]) + 1;
  const mz = Math.ceil(radiusMm / spacing[2]) + 1;
  const x0 = Math.max(0, box.x0 - mx);
  const x1 = Math.min(nx, box.x1 + mx);
  const y0 = Math.max(0, box.y0 - my);
  const y1 = Math.min(ny, box.y1 + my);
  const z0 = Math.max(0, box.z0 - mz);
  const z1 = Math.min(nz, box.z1 + mz);
  const lx = x1 - x0;
  const ly = y1 - y0;
  const limit = radiusMm * radiusMm + 1e-9 * Math.max(1, radiusMm * radiusMm);
  const slab = Math.max(4, Math.floor(slabVoxels / (lx * ly)) - 2 * mz);
  const px = Float64Array.from({ length: lx }, (_, i) => i * spacing[0]);
  const py = Float64Array.from({ length: ly }, (_, i) => i * spacing[1]);
  for (let zs = z0; zs < z1; zs += slab) {
    const ze = Math.min(zs + slab, z1);
    const lz0 = Math.max(0, zs - mz);
    const lz1 = Math.min(nz, ze + mz);
    const lz = lz1 - lz0;
    const data = new Uint8Array(lx * ly * lz);
    let any = false;
    for (let k = 0; k < lz; k++) {
      for (let j = 0; j < ly; j++) {
        let n = x0 + nx * (y0 + j + ny * (lz0 + k));
        let l = lx * (j + ly * k);
        for (let i = 0; i < lx; i++, n++, l++) {
          if (mask.get(n)) {
            data[l] = 1;
            any = true;
          }
        }
      }
    }
    if (!any) continue;
    const grid: Grid = { data, nx: lx, ny: ly, nz: lz, px, py, pz: Float64Array.from({ length: lz }, (_, i) => i * spacing[2]) };
    const d = squaredDistance(grid, 1);
    for (let k = zs - lz0; k < ze - lz0; k++) {
      for (let j = 0; j < ly; j++) {
        let n = x0 + nx * (y0 + j + ny * (lz0 + k));
        let l = lx * (j + ly * k);
        for (let i = 0; i < lx; i++, n++, l++) if (d[l] <= limit) out.set(n);
      }
    }
    yield (ze - z0) / (z1 - z0);
  }
  return out;
}

// ───────────────────────── 区間・見積もり ─────────────────────────

/** ビット列を `Runs`（[start, len, …]・1 区間は 1 行を超えない）にする。走査は外接箱の中だけ。 */
export function* toRuns(mask: BitMask, dims: Dims, box: Box): Generator<Tick, Runs> {
  const [nx, ny] = dims;
  const list = new IntList();
  const pacer = new Pacer();
  let c = 0;
  for (let k = box.z0; k < box.z1; k++) {
    for (let j = box.y0; j < box.y1; j++) {
      const row = nx * (j + ny * k);
      let start = -1;
      for (let i = box.x0; i < box.x1; i++) {
        if (mask.get(row + i)) {
          if (start < 0) start = row + i;
        } else if (start >= 0) {
          list.push(start, row + i - start);
          start = -1;
        }
      }
      if (start >= 0) list.push(start, row + box.x1 - start);
      if ((++c & 255) === 0 && pacer.due()) yield (k - box.z0) / (box.z1 - box.z0);
    }
  }
  return list.toArray();
}

/**
 * 骨の除去の作業メモリの見積もり（バイト）。呼ぶ側がバジェットと比べる。
 * ビット列 3 本（塊・広げた結果・保護）＋ 空洞埋めの局所ビット列と前線 ＋ 領域成長の前線 ＋ 距離変換 1 枚分 ＋ 区間（1 行 2 区間とする）。
 */
export function estimateBoneRemovalBytes(dims: Dims, box: Box): number {
  const N = dims[0] * dims[1] * dims[2];
  const bx = box.x1 - box.x0;
  const by = box.y1 - box.y0;
  const bz = box.z1 - box.z0;
  const faces = 2 * (bx * by + by * bz + bz * bx);
  const masks = 3 * Math.ceil(N / 8);
  const fill = Math.ceil(((bx + 2) * (by + 2) * (bz + 2)) / 8) + 4 * 2 * faces;
  const grow = 4 * 2 * faces;
  const slab = SLAB_VOXELS * 9;
  const runs = by * bz * 2 * 8;
  return Math.ceil((masks + fill + grow + slab + runs) * GC_OVERLAP);
}
/** 実測（512×512×300 の合成）で、配列が解放される前に重なる分を含めたピークは見積もりの 1.4 倍だった。 */
const GC_OVERLAP = 1.5;

// ───────────────────────── 全体 ─────────────────────────

export interface BoneRemovalInput {
  /** 利用者が拾った点の添字（縁の部分容積にあることが多い）。 */
  pickIdx: number;
  stats: { mean: number; sd: number; T: number };
  /** 守る領域（{@link protectRegion} の結果を OR したもの）。 */
  protect?: BitMask | null;
  /** すでに除いたボクセルか。起点がそうなら、塊を作らずに `already` を返す。 */
  removed?: (idx: number) => boolean;
  /** 縁の幅の上限（mm）。既定は {@link defaultLMaxMm}。 */
  lMaxMm?: number;
  /** 拾った点から T 以上のボクセルを探す距離（mm）。既定は L_max。 */
  seedSearchMm?: number;
  /** 作業メモリの上限（バイト）。{@link estimateBoneRemovalBytes} がこれを超えれば作業を始めず理由を返す。 */
  budgetBytes?: number;
}

export type BoneRemovalResult =
  | {
      ok: true;
      runs: Runs;
      voxels: number;
      volumeMl: number;
      filledVoxels: number;
      filledMl: number;
      rMm: number;
      dilationMm: number;
      /** 保護領域に当たったため除去から外したボクセル数。 */
      protectedKept: number;
      excludedRays: number;
      validRays: number;
      box: Box;
      seedIdx: number;
    }
  | { ok: false; reason: "no-seed" }
  | { ok: false; reason: "already" }
  | { ok: false; reason: "over-budget"; bytes: number }
  | { ok: false; reason: "edge-insufficient"; valid: number; excluded: number; evaluated: number };

/** 内側の処理の進み具合（0〜1）を、全体の `lo`〜`hi` に写して返す。 */
function* ranged<T>(g: Generator<Tick, T>, lo: number, hi: number): Generator<Tick, T> {
  let r = g.next();
  while (!r.done) {
    yield lo + (hi - lo) * r.value;
    r = g.next();
  }
  return r.value;
}

/** 骨の塊の決定の全体。結果は区間（runs）と、画面に出す数値。ボリューム・表示用の配列は変えない。 */
export function* planBoneRemoval(data: ArrayLike<number>, dims: Dims, spacing: Vec3, input: BoneRemovalInput): Generator<Tick, BoneRemovalResult> {
  const { stats } = input;
  const lMax = input.lMaxMm ?? defaultLMaxMm(spacing);
  const seed = findSeedAbove(data, dims, spacing, input.pickIdx, stats.T, input.seedSearchMm ?? lMax);
  if (seed === null) return { ok: false, reason: "no-seed" };
  if (input.removed?.(seed)) return { ok: false, reason: "already" };
  const grown = yield* ranged(growAbove(data, dims, seed, stats.T), 0, 0.2);
  if (!grown) return { ok: false, reason: "no-seed" };
  yield 0.2;
  const { mask, box } = grown;
  if (input.budgetBytes !== undefined) {
    const bytes = estimateBoneRemovalBytes(dims, box);
    if (bytes > input.budgetBytes) return { ok: false, reason: "over-budget", bytes };
  }
  const filledVoxels = yield* ranged(fillCavities(mask, dims, box, input.protect), 0.2, 0.4);
  yield 0.4;
  const edge = yield* ranged(edgeWidth(data, dims, spacing, mask, box, stats, { lMaxMm: lMax }), 0.4, 0.6);
  if (!edge.ok) return { ok: false, reason: "edge-insufficient", valid: edge.valid, excluded: edge.excluded, evaluated: edge.evaluated };
  yield 0.6;
  const grownBox: Box = {
    x0: Math.max(0, box.x0 - Math.ceil(edge.dilationMm / spacing[0]) - 1),
    x1: Math.min(dims[0], box.x1 + Math.ceil(edge.dilationMm / spacing[0]) + 1),
    y0: Math.max(0, box.y0 - Math.ceil(edge.dilationMm / spacing[1]) - 1),
    y1: Math.min(dims[1], box.y1 + Math.ceil(edge.dilationMm / spacing[1]) + 1),
    z0: Math.max(0, box.z0 - Math.ceil(edge.dilationMm / spacing[2]) - 1),
    z1: Math.min(dims[2], box.z1 + Math.ceil(edge.dilationMm / spacing[2]) + 1),
  };
  const out = yield* ranged(dilateInBox(mask, dims, spacing, box, edge.dilationMm), 0.6, 0.8);
  let protectedKept = 0;
  if (input.protect) {
    const [nx, ny] = dims;
    const p = input.protect;
    for (let k = grownBox.z0; k < grownBox.z1; k++)
      for (let j = grownBox.y0; j < grownBox.y1; j++) {
        const row = nx * (j + ny * k);
        for (let i = grownBox.x0; i < grownBox.x1; i++) {
          if (out.get(row + i) && p.get(row + i)) {
            out.clear(row + i);
            protectedKept++;
          }
        }
      }
  }
  yield 0.8;
  const runs = yield* ranged(toRuns(out, dims, grownBox), 0.8, 1);
  let voxels = 0;
  for (let r = 1; r < runs.length; r += 2) voxels += runs[r];
  const voxelMl = (spacing[0] * spacing[1] * spacing[2]) / 1000;
  return {
    ok: true,
    runs,
    voxels,
    volumeMl: voxels * voxelMl,
    filledVoxels,
    filledMl: filledVoxels * voxelMl,
    rMm: edge.rMm,
    dilationMm: edge.dilationMm,
    protectedKept,
    excludedRays: edge.excluded,
    validRays: edge.valid,
    box: grownBox,
    seedIdx: seed,
  };
}
